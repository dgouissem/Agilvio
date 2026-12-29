// Step 2: the database jobs. Run before the apps, at every release.
targetScope = 'resourceGroup'

@allowed(['staging', 'production'])
param environmentName string
param location string = resourceGroup().location
@description('Image tag to run: the Git commit')
param imageTag string
@description('Only after a restore: the name of the restored PostgreSQL server')
param postgresName string = ''

var short = environmentName == 'production' ? 'prod' : 'stag'
var suffix = take(uniqueString(resourceGroup().id), 6)
var tags = { application: 'delivery-platform', environment: environmentName }
var vault = 'https://kv-dp-${short}-p-${suffix}${az.environment().suffixes.keyvaultDns}/secrets'

resource environment 'Microsoft.App/managedEnvironments@2025-01-01' existing = { name: 'cae-dp-${short}' }
resource registry 'Microsoft.ContainerRegistry/registries@2023-07-01' existing = { name: 'crdp${short}${suffix}' }
resource postgres 'Microsoft.DBforPostgreSQL/flexibleServers@2024-08-01' existing = {
  name: empty(postgresName) ? 'psql-dp-${short}-${suffix}' : postgresName
}
resource opsId 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' existing = { name: 'id-dp-${short}-ops' }

func fromVault(vault string, name string, identity string) object => {
  name: name
  keyVaultUrl: '${vault}/${name}'
  identity: identity
}

var jobSettings = { triggerType: 'Manual', replicaTimeout: 1800, replicaRetryLimit: 0, manualTriggerConfig: { parallelism: 1, replicaCompletionCount: 1 } }

resource dbSetup 'Microsoft.App/jobs@2025-01-01' = {
  name: 'dp-db-setup'
  location: location
  tags: tags
  identity: { type: 'UserAssigned', userAssignedIdentities: { '${opsId.id}': {} } }
  properties: {
    environmentId: environment.id
    workloadProfileName: 'Consumption'
    configuration: union(jobSettings, {
      registries: [{ server: registry.properties.loginServer, identity: opsId.id }]
      secrets: [
        fromVault(vault, 'postgres-admin-password', opsId.id)
        fromVault(vault, 'dp-owner-password', opsId.id)
        fromVault(vault, 'dp-api-password', opsId.id)
        fromVault(vault, 'dp-keycloak-password', opsId.id)
      ]
    })
    template: {
      containers: [{
        name: 'psql'
        image: '${registry.properties.loginServer}/postgres:16'
        command: ['/bin/sh', '-c', 'printf "%s" "$SETUP_SQL" | psql -d postgres -f -']
        resources: { cpu: json('0.25'), memory: '0.5Gi' }
        env: [
          { name: 'SETUP_SQL', value: loadTextContent('../postgres/production-roles.sql') }
          { name: 'PGHOST', value: postgres.properties.fullyQualifiedDomainName }
          { name: 'PGUSER', value: 'dpadmin' }
          { name: 'PGSSLMODE', value: 'require' }
          { name: 'PGPASSWORD', secretRef: 'postgres-admin-password' }
          { name: 'DP_OWNER_PASSWORD', secretRef: 'dp-owner-password' }
          { name: 'DP_API_PASSWORD', secretRef: 'dp-api-password' }
          { name: 'DP_KEYCLOAK_PASSWORD', secretRef: 'dp-keycloak-password' }
        ]
      }]
    }
  }
}

// Migrations by default; the same job runs the operator scripts with another command.
resource migrate 'Microsoft.App/jobs@2025-01-01' = {
  name: 'dp-migrate'
  location: location
  tags: tags
  identity: { type: 'UserAssigned', userAssignedIdentities: { '${opsId.id}': {} } }
  properties: {
    environmentId: environment.id
    workloadProfileName: 'Consumption'
    configuration: union(jobSettings, {
      registries: [{ server: registry.properties.loginServer, identity: opsId.id }]
      secrets: [fromVault(vault, 'migration-database-url', opsId.id)]
    })
    template: {
      containers: [{
        name: 'tools'
        image: '${registry.properties.loginServer}/dp-tools:${imageTag}'
        resources: { cpu: json('0.5'), memory: '1Gi' }
        env: [{ name: 'MIGRATION_DATABASE_URL', secretRef: 'migration-database-url' }]
      }]
    }
  }
}
