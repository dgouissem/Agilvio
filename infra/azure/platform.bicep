// Step 1: everything that must exist before the containers: network, logs,
// registry, identities, key vaults, storage, PostgreSQL, Container Apps environment.
targetScope = 'resourceGroup'

@description('staging or production: part of every name')
@allowed(['staging', 'production'])
param environmentName string
param location string = resourceGroup().location
@description('Password of the PostgreSQL administrator. Used by the database set-up job only.')
@secure()
param postgresAdminPassword string
@description('Burstable for staging and the pilot; General Purpose when high availability is on')
param postgresSku { name: string, tier: 'Burstable' | 'GeneralPurpose' } = { name: 'Standard_B2s', tier: 'Burstable' }
param postgresHighAvailability bool = false
@description('Object ID of the person or group who fills in the platform key vault')
param vaultAdminObjectId string
@allowed(['User', 'Group', 'ServicePrincipal'])
param vaultAdminType string = 'User'

var short = environmentName == 'production' ? 'prod' : 'stag'
var suffix = take(uniqueString(resourceGroup().id), 6)
var tags = { application: 'delivery-platform', environment: environmentName }
var roles = {
  acrPull: '7f951dda-4ed3-4680-a7ca-43fe172d538d'
  secretsUser: '4633458b-17de-408a-b874-0445c86b69e6'
  secretsOfficer: 'b86a8fe4-44ce-4948-aee5-eccb2c155cd7'
  blobDataOwner: 'b7e6dc6d-f1e8-4753-8033-0f276bb0955b'
  blobDataContributor: 'ba92f5b4-2d11-453d-a403-e96b0029c9fe'
}

// ---------------------------------------------------------------- network
resource vnet 'Microsoft.Network/virtualNetworks@2024-05-01' = {
  name: 'vnet-dp-${short}'
  location: location
  tags: tags
  properties: {
    addressSpace: { addressPrefixes: ['10.20.0.0/16'] }
    subnets: [
      {
        name: 'apps'
        properties: {
          addressPrefix: '10.20.0.0/26'
          delegations: [{ name: 'aca', properties: { serviceName: 'Microsoft.App/environments' } }]
        }
      }
      {
        name: 'postgres'
        properties: {
          addressPrefix: '10.20.1.0/28'
          networkSecurityGroup: { id: dbNsg.id }
          // Azure adds this one itself, for the backups: named here so that a new run keeps it.
          serviceEndpoints: [{ service: 'Microsoft.Storage' }]
          delegations: [{ name: 'pg', properties: { serviceName: 'Microsoft.DBforPostgreSQL/flexibleServers' } }]
        }
      }
    ]
  }
  resource apps 'subnets' existing = { name: 'apps' }
  resource db 'subnets' existing = { name: 'postgres' }
}

// Only the apps subnet reaches PostgreSQL.
resource dbNsg 'Microsoft.Network/networkSecurityGroups@2024-05-01' = {
  name: 'nsg-dp-${short}-postgres'
  location: location
  tags: tags
  properties: {
    securityRules: [
      {
        name: 'postgres-from-apps'
        properties: {
          priority: 100, direction: 'Inbound', access: 'Allow', protocol: 'Tcp'
          sourceAddressPrefix: '10.20.0.0/26', sourcePortRange: '*'
          destinationAddressPrefix: '10.20.1.0/28', destinationPortRange: '5432'
        }
      }
      {
        // The servers of the database talk to each other when high availability is on.
        name: 'postgres-within-subnet'
        properties: {
          priority: 110, direction: 'Inbound', access: 'Allow', protocol: '*'
          sourceAddressPrefix: '10.20.1.0/28', sourcePortRange: '*'
          destinationAddressPrefix: '10.20.1.0/28', destinationPortRange: '*'
        }
      }
      {
        name: 'deny-other-vnet'
        properties: {
          priority: 4000, direction: 'Inbound', access: 'Deny', protocol: '*'
          sourceAddressPrefix: 'VirtualNetwork', sourcePortRange: '*'
          destinationAddressPrefix: '*', destinationPortRange: '*'
        }
      }
    ]
  }
}

resource dbZone 'Microsoft.Network/privateDnsZones@2020-06-01' = {
  name: 'dp-${short}.private.postgres.database.azure.com'
  location: 'global'
  tags: tags
  resource link 'virtualNetworkLinks' = {
    name: 'vnet'
    location: 'global'
    properties: { registrationEnabled: false, virtualNetwork: { id: vnet.id } }
  }
}

// ---------------------------------------------------------------- logs and registry
resource logs 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: 'log-dp-${short}'
  location: location
  tags: tags
  properties: { sku: { name: 'PerGB2018' }, retentionInDays: 30, workspaceCapping: { dailyQuotaGb: 1 } }
}

resource registry 'Microsoft.ContainerRegistry/registries@2023-07-01' = {
  name: 'crdp${short}${suffix}'
  location: location
  tags: tags
  sku: { name: 'Basic' }
  properties: { adminUserEnabled: false }
}

// ---------------------------------------------------------------- identities: one per job to do
var identityNames = ['api', 'keycloak', 'web', 'ops', 'data']
resource identities 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = [for name in identityNames: {
  name: 'id-dp-${short}-${name}'
  location: location
  tags: tags
}]
resource pullImages 'Microsoft.Authorization/roleAssignments@2022-04-01' = [for (name, i) in identityNames: {
  name: guid(registry.id, name, roles.acrPull)
  scope: registry
  properties: {
    principalId: identities[i].properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.acrPull)
  }
}]

// ---------------------------------------------------------------- secrets
// "platform": the platform's own secrets, read one by one (roles set in step 2).
// "tenants": secrets the API itself writes for each company's connections.
var vaultProperties = {
  sku: { family: 'A', name: 'standard' }
  tenantId: subscription().tenantId
  enableRbacAuthorization: true
  enableSoftDelete: true
  softDeleteRetentionInDays: 90
  enablePurgeProtection: true
}
resource platformVault 'Microsoft.KeyVault/vaults@2023-07-01' = {
  name: 'kv-dp-${short}-p-${suffix}'
  location: location
  tags: tags
  properties: vaultProperties
}
resource tenantsVault 'Microsoft.KeyVault/vaults@2023-07-01' = {
  name: 'kv-dp-${short}-t-${suffix}'
  location: location
  tags: tags
  properties: vaultProperties
}
resource apiWritesTenantSecrets 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(tenantsVault.id, 'api', roles.secretsOfficer)
  scope: tenantsVault
  properties: {
    principalId: identities[0].properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.secretsOfficer)
  }
}
resource adminWritesPlatformSecrets 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(platformVault.id, vaultAdminObjectId, roles.secretsOfficer)
  scope: platformVault
  properties: {
    principalId: vaultAdminObjectId
    principalType: vaultAdminType
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.secretsOfficer)
  }
}

// ---------------------------------------------------------------- attachments
// Reachable from the internet, because browsers download with 5-minute links;
// no anonymous access and no account keys.
resource storage 'Microsoft.Storage/storageAccounts@2024-01-01' = {
  name: 'stdp${short}${suffix}'
  location: location
  tags: tags
  kind: 'StorageV2'
  sku: { name: 'Standard_ZRS' }
  properties: {
    allowBlobPublicAccess: false
    allowSharedKeyAccess: false
    minimumTlsVersion: 'TLS1_2'
    supportsHttpsTrafficOnly: true
  }
  resource blobs 'blobServices' = {
    name: 'default'
    properties: {
      deleteRetentionPolicy: { enabled: true, days: 14 }
      containerDeleteRetentionPolicy: { enabled: true, days: 14 }
    }
    // Company exports and erasure receipts wait here for the operator.
    resource exports 'containers' = { name: 'company-exports' }
  }
  // An export holds everything a company has: it does not stay longer than a week.
  resource cleaning 'managementPolicies' = {
    name: 'default'
    properties: {
      policy: {
        rules: [{
          name: 'delete-company-exports'
          type: 'Lifecycle'
          definition: {
            filters: { blobTypes: ['blockBlob'], prefixMatch: ['company-exports/'] }
            actions: { baseBlob: { delete: { daysAfterModificationGreaterThan: 7 } } }
          }
        }]
      }
    }
  }
}
// The API opens a file only after Defender has tagged it "No threats found".
resource scanning 'Microsoft.Security/defenderForStorageSettings@2025-01-01' = {
  name: 'current'
  scope: storage
  properties: {
    isEnabled: true
    overrideSubscriptionLevelSettings: true
    malwareScanning: { onUpload: { isEnabled: true, capGBPerMonth: 50 } }
    sensitiveDataDiscovery: { isEnabled: false }
  }
}
resource apiUsesBlobs 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(storage.id, 'api', roles.blobDataOwner)
  scope: storage
  properties: {
    principalId: identities[0].properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.blobDataOwner)
  }
}

// The company export and erasure job: files of every company, and their secrets.
resource dataUsesBlobs 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(storage.id, 'data', roles.blobDataContributor)
  scope: storage
  properties: {
    principalId: identities[4].properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.blobDataContributor)
  }
}
resource dataRemovesTenantSecrets 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(tenantsVault.id, 'data', roles.secretsOfficer)
  scope: tenantsVault
  properties: {
    principalId: identities[4].properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.secretsOfficer)
  }
}

// ---------------------------------------------------------------- PostgreSQL, private only
resource postgres 'Microsoft.DBforPostgreSQL/flexibleServers@2024-08-01' = {
  name: 'psql-dp-${short}-${suffix}'
  location: location
  tags: tags
  sku: postgresSku
  properties: {
    version: '16'
    administratorLogin: 'dpadmin'
    administratorLoginPassword: postgresAdminPassword
    storage: { storageSizeGB: 32, autoGrow: 'Enabled' }
    backup: { backupRetentionDays: environmentName == 'production' ? 35 : 7, geoRedundantBackup: 'Disabled' }
    highAvailability: { mode: postgresHighAvailability ? 'ZoneRedundant' : 'Disabled' }
    network: { delegatedSubnetResourceId: vnet::db.id, privateDnsZoneArmResourceId: dbZone.id }
  }
  dependsOn: [dbZone::link]
}

// ---------------------------------------------------------------- where the containers run
resource environment 'Microsoft.App/managedEnvironments@2025-01-01' = {
  name: 'cae-dp-${short}'
  location: location
  tags: tags
  properties: {
    zoneRedundant: true
    vnetConfiguration: { infrastructureSubnetId: vnet::apps.id, internal: false }
    workloadProfiles: [{ name: 'Consumption', workloadProfileType: 'Consumption' }]
    appLogsConfiguration: {
      destination: 'log-analytics'
      logAnalyticsConfiguration: { customerId: logs.properties.customerId, sharedKey: logs.listKeys().primarySharedKey }
    }
  }
}

output registryName string = registry.name
output platformVaultName string = platformVault.name
output storageAccountName string = storage.name
output postgresServerName string = postgres.name
output appsDomain string = environment.properties.defaultDomain
output domainVerificationId string = environment.properties.customDomainConfiguration.customDomainVerificationId
