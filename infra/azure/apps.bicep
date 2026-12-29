// Step 3: the three container apps, and the company export and erasure job. Run at every release, after the migrations.
targetScope = 'resourceGroup'

@allowed(['staging', 'production'])
param environmentName string
param location string = resourceGroup().location
@description('Image tag to run: the Git commit')
param imageTag string
@description('Only after a restore: the name of the restored PostgreSQL server')
param postgresName string = ''
param webHost string
param apiHost string
param authHost string
@description('false for the first run (adds the addresses), true from then on (certificates)')
param bindCertificates bool
param smtpHost string
param smtpPort string = '587'
param smtpUser string
param mailFrom string
@allowed(['off', 'anthropic', 'azure-openai', 'mistral'])
param aiProvider string = 'off'
@description('Extra API settings that are not secret, such as AI_MODEL or GITHUB_APP_ID')
param extraApiSettings { name: string, value: string }[] = []
@description('Extra API secrets: the environment name and its name in the platform vault')
param extraApiSecrets { name: string, secret: string }[] = []

var short = environmentName == 'production' ? 'prod' : 'stag'
var suffix = take(uniqueString(resourceGroup().id), 6)
var tags = { application: 'delivery-platform', environment: environmentName }
var vault = 'https://kv-dp-${short}-p-${suffix}${az.environment().suffixes.keyvaultDns}/secrets'

resource environment 'Microsoft.App/managedEnvironments@2025-01-01' existing = { name: 'cae-dp-${short}' }
resource registry 'Microsoft.ContainerRegistry/registries@2023-07-01' existing = { name: 'crdp${short}${suffix}' }
resource storage 'Microsoft.Storage/storageAccounts@2024-01-01' existing = { name: 'stdp${short}${suffix}' }
resource postgres 'Microsoft.DBforPostgreSQL/flexibleServers@2024-08-01' existing = {
  name: empty(postgresName) ? 'psql-dp-${short}-${suffix}' : postgresName
}
resource apiId 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' existing = { name: 'id-dp-${short}-api' }
resource keycloakId 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' existing = { name: 'id-dp-${short}-keycloak' }
resource dataId 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' existing = { name: 'id-dp-${short}-data' }
resource webId 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' existing = { name: 'id-dp-${short}-web' }

func fromVault(vault string, name string, identity string) object => {
  name: name
  keyVaultUrl: '${vault}/${name}'
  identity: identity
}

// ---------------------------------------------------------------- addresses and certificates
var hosts = [webHost, apiHost, authHost]
resource certificates 'Microsoft.App/managedEnvironments/managedCertificates@2025-01-01' = [for host in hosts: if (bindCertificates) {
  parent: environment
  name: 'cert-${replace(host, '.', '-')}'
  location: location
  tags: tags
  properties: { subjectName: host, domainControlValidation: 'CNAME' }
}]
func domain(host string, certificateId string) object => empty(certificateId)
  ? { name: host, bindingType: 'Disabled' }
  : { name: host, bindingType: 'SniEnabled', certificateId: certificateId }

// ---------------------------------------------------------------- Keycloak: one replica
resource keycloak 'Microsoft.App/containerApps@2025-01-01' = {
  name: 'dp-keycloak'
  location: location
  tags: tags
  identity: { type: 'UserAssigned', userAssignedIdentities: { '${keycloakId.id}': {} } }
  properties: {
    environmentId: environment.id
    workloadProfileName: 'Consumption'
    configuration: {
      activeRevisionsMode: 'Single'
      registries: [{ server: registry.properties.loginServer, identity: keycloakId.id }]
      secrets: [
        fromVault(vault, 'dp-keycloak-password', keycloakId.id)
        fromVault(vault, 'keycloak-bootstrap-password', keycloakId.id)
        fromVault(vault, 'keycloak-admin-client-secret', keycloakId.id)
        fromVault(vault, 'smtp-password', keycloakId.id)
      ]
      ingress: {
        external: true
        targetPort: 8080
        customDomains: [domain(authHost, bindCertificates ? certificates[2].id : '')]
      }
    }
    template: {
      scale: { minReplicas: 1, maxReplicas: 1 }
      containers: [{
        name: 'keycloak'
        image: '${registry.properties.loginServer}/dp-keycloak:${imageTag}'
        resources: { cpu: json('1.0'), memory: '2Gi' }
        env: [
          { name: 'KC_HOSTNAME', value: 'https://${authHost}' }
          { name: 'KC_HTTP_ENABLED', value: 'true' }
          { name: 'KC_PROXY_HEADERS', value: 'xforwarded' }
          { name: 'KC_DB_URL', value: 'jdbc:postgresql://${postgres.properties.fullyQualifiedDomainName}:5432/keycloak?sslmode=verify-full&sslfactory=org.postgresql.ssl.DefaultJavaSSLFactory' }
          { name: 'KC_DB_USERNAME', value: 'dp_keycloak' }
          { name: 'KC_DB_PASSWORD', secretRef: 'dp-keycloak-password' }
          { name: 'KC_BOOTSTRAP_ADMIN_USERNAME', value: 'bootstrap-admin' }
          { name: 'KC_BOOTSTRAP_ADMIN_PASSWORD', secretRef: 'keycloak-bootstrap-password' }
          { name: 'DP_WEB_ORIGIN', value: 'https://${webHost}' }
          { name: 'DP_ADMIN_CLIENT_SECRET', secretRef: 'keycloak-admin-client-secret' }
          { name: 'DP_SMTP_HOST', value: smtpHost }
          { name: 'DP_SMTP_PORT', value: smtpPort }
          { name: 'DP_SMTP_USER', value: smtpUser }
          { name: 'DP_SMTP_PASSWORD', secretRef: 'smtp-password' }
          { name: 'DP_SMTP_FROM', value: mailFrom }
        ]
        probes: [
          { type: 'Startup', httpGet: { path: '/health/started', port: 9000 }, periodSeconds: 10, failureThreshold: 10, initialDelaySeconds: 20 }
          { type: 'Readiness', httpGet: { path: '/health/ready', port: 9000 }, periodSeconds: 10, timeoutSeconds: 5 }
          { type: 'Liveness', httpGet: { path: '/health/live', port: 9000 }, periodSeconds: 30, timeoutSeconds: 5 }
        ]
      }]
    }
  }
}

// ---------------------------------------------------------------- API: never zero replicas, it runs the background jobs
resource api 'Microsoft.App/containerApps@2025-01-01' = {
  name: 'dp-api'
  location: location
  tags: tags
  identity: { type: 'UserAssigned', userAssignedIdentities: { '${apiId.id}': {} } }
  properties: {
    environmentId: environment.id
    workloadProfileName: 'Consumption'
    configuration: {
      activeRevisionsMode: 'Single'
      registries: [{ server: registry.properties.loginServer, identity: apiId.id }]
      secrets: concat([
        fromVault(vault, 'database-url', apiId.id)
        fromVault(vault, 'keycloak-admin-client-secret', apiId.id)
        fromVault(vault, 'smtp-password', apiId.id)
      ], map(extraApiSecrets, s => fromVault(vault, s.secret, apiId.id)))
      ingress: {
        external: true
        targetPort: 3000
        customDomains: [domain(apiHost, bindCertificates ? certificates[1].id : '')]
      }
    }
    template: {
      scale: {
        minReplicas: environmentName == 'production' ? 2 : 1
        maxReplicas: 3
        rules: [{ name: 'http', http: { metadata: { concurrentRequests: '50' } } }]
      }
      containers: [{
        name: 'api'
        image: '${registry.properties.loginServer}/dp-api:${imageTag}'
        resources: { cpu: json('0.5'), memory: '1Gi' }
        env: concat([
          { name: 'DATABASE_URL', secretRef: 'database-url' }
          { name: 'OIDC_ISSUER', value: 'https://${authHost}/realms/delivery-platform' }
          { name: 'OIDC_AUDIENCE', value: 'delivery-platform-api' }
          { name: 'WEB_ORIGIN', value: 'https://${webHost}' }
          { name: 'API_PUBLIC_URL', value: 'https://${apiHost}' }
          { name: 'KEYCLOAK_ADMIN_CLIENT_SECRET', secretRef: 'keycloak-admin-client-secret' }
          // Tells the Azure libraries which identity to use.
          { name: 'AZURE_CLIENT_ID', value: apiId.properties.clientId }
          { name: 'AZURE_STORAGE_ACCOUNT_URL', value: 'https://${storage.name}.blob.${az.environment().suffixes.storage}' }
          { name: 'FILE_SCAN', value: 'defender' }
          { name: 'SECRET_STORE', value: 'keyvault' }
          { name: 'AZURE_KEY_VAULT_URL', value: 'https://kv-dp-${short}-t-${suffix}${az.environment().suffixes.keyvaultDns}' }
          { name: 'SMTP_HOST', value: smtpHost }
          { name: 'SMTP_PORT', value: smtpPort }
          { name: 'SMTP_USER', value: smtpUser }
          { name: 'SMTP_PASSWORD', secretRef: 'smtp-password' }
          { name: 'MAIL_FROM', value: 'Delivery Platform (pilot) <${mailFrom}>' }
          { name: 'AI_PROVIDER', value: aiProvider }
        ], extraApiSettings, map(extraApiSecrets, s => { name: s.name, secretRef: s.secret }))
        probes: [
          { type: 'Startup', httpGet: { path: '/api/v1/health', port: 3000 }, periodSeconds: 3, failureThreshold: 10, initialDelaySeconds: 3 }
          { type: 'Readiness', httpGet: { path: '/api/v1/health', port: 3000 }, periodSeconds: 10 }
          { type: 'Liveness', httpGet: { path: '/api/v1/health', port: 3000 }, periodSeconds: 30, timeoutSeconds: 5 }
        ]
      }]
    }
  }
}

// ---------------------------------------------------------------- web app
resource web 'Microsoft.App/containerApps@2025-01-01' = {
  name: 'dp-web'
  location: location
  tags: tags
  identity: { type: 'UserAssigned', userAssignedIdentities: { '${webId.id}': {} } }
  properties: {
    environmentId: environment.id
    workloadProfileName: 'Consumption'
    configuration: {
      activeRevisionsMode: 'Single'
      registries: [{ server: registry.properties.loginServer, identity: webId.id }]
      ingress: {
        external: true
        targetPort: 8080
        customDomains: [domain(webHost, bindCertificates ? certificates[0].id : '')]
      }
    }
    template: {
      scale: { minReplicas: environmentName == 'production' ? 2 : 1, maxReplicas: 3 }
      containers: [{
        name: 'web'
        image: '${registry.properties.loginServer}/dp-web:${imageTag}'
        resources: { cpu: json('0.25'), memory: '0.5Gi' }
        probes: [{ type: 'Liveness', httpGet: { path: '/healthz', port: 8080 }, periodSeconds: 30 }]
      }]
    }
  }
}

// ---------------------------------------------------------------- company export and erasure: runs only when an operator starts it
resource companyData 'Microsoft.App/jobs@2025-01-01' = {
  name: 'dp-company-data'
  location: location
  tags: tags
  identity: { type: 'UserAssigned', userAssignedIdentities: { '${dataId.id}': {} } }
  properties: {
    environmentId: environment.id
    workloadProfileName: 'Consumption'
    configuration: {
      triggerType: 'Manual'
      replicaTimeout: 3600
      replicaRetryLimit: 0
      manualTriggerConfig: { parallelism: 1, replicaCompletionCount: 1 }
      registries: [{ server: registry.properties.loginServer, identity: dataId.id }]
      secrets: concat([
        fromVault(vault, 'migration-database-url', dataId.id)
        fromVault(vault, 'keycloak-admin-client-secret', dataId.id)
      ], map(extraApiSecrets, s => fromVault(vault, s.secret, dataId.id)))
    }
    template: {
      containers: [{
        name: 'tools'
        image: '${registry.properties.loginServer}/dp-tools:${imageTag}'
        // Started without a command by mistake, it only prints this.
        command: ['echo', 'Start this job with infra/azure/run-tool.sh']
        // The whole export passes through memory.
        resources: { cpu: json('2.0'), memory: '4Gi' }
        env: concat([
          { name: 'MIGRATION_DATABASE_URL', secretRef: 'migration-database-url' }
          { name: 'OIDC_ISSUER', value: 'https://${authHost}/realms/delivery-platform' }
          { name: 'KEYCLOAK_ADMIN_CLIENT_SECRET', secretRef: 'keycloak-admin-client-secret' }
          { name: 'AZURE_CLIENT_ID', value: dataId.properties.clientId }
          { name: 'AZURE_STORAGE_ACCOUNT_URL', value: 'https://${storage.name}.blob.${az.environment().suffixes.storage}' }
          { name: 'SECRET_STORE', value: 'keyvault' }
          { name: 'AZURE_KEY_VAULT_URL', value: 'https://kv-dp-${short}-t-${suffix}${az.environment().suffixes.keyvaultDns}' }
        ], extraApiSettings, map(extraApiSecrets, s => { name: s.name, secretRef: s.secret }))
      }]
    }
  }
}
