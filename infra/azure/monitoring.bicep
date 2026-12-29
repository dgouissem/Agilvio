// Optional, once per environment: emails when something is wrong, and a budget.
targetScope = 'resourceGroup'

@allowed(['staging', 'production'])
param environmentName string
param alertEmail string
@description('Monthly amount in the currency of your subscription')
param monthlyBudget int
@description('First day of the current month, such as 2027-01-01')
param budgetStart string

var short = environmentName == 'production' ? 'prod' : 'stag'
var suffix = take(uniqueString(resourceGroup().id), 6)

resource api 'Microsoft.App/containerApps@2025-01-01' existing = { name: 'dp-api' }
resource keycloak 'Microsoft.App/containerApps@2025-01-01' existing = { name: 'dp-keycloak' }
resource postgres 'Microsoft.DBforPostgreSQL/flexibleServers@2024-08-01' existing = { name: 'psql-dp-${short}-${suffix}' }

resource people 'Microsoft.Insights/actionGroups@2023-01-01' = {
  name: 'ag-dp-${short}'
  location: 'global'
  properties: {
    groupShortName: 'dp-${short}'
    enabled: true
    emailReceivers: [{ name: 'operators', emailAddress: alertEmail, useCommonAlertSchema: true }]
  }
}

type Rule = {
  name: string
  text: string
  scope: string
  metricNamespace: string
  metric: string
  aggregation: 'Average' | 'Maximum' | 'Total'
  operator: 'GreaterThan' | 'LessThan'
  threshold: int
  severity: int
  dimensions: { name: string, operator: 'Include', values: string[] }[]
}
var apps = 'Microsoft.App/containerApps'
var database = 'Microsoft.DBforPostgreSQL/flexibleServers'
var rules Rule[] = [
  { name: 'api-errors', text: 'More than 10 API answers with a 5xx status in 5 minutes', scope: api.id, metricNamespace: apps, metric: 'Requests', aggregation: 'Total', operator: 'GreaterThan', threshold: 10, severity: 2, dimensions: [{ name: 'statusCodeCategory', operator: 'Include', values: ['5xx'] }] }
  { name: 'api-stopped', text: 'No running copy of the API', scope: api.id, metricNamespace: apps, metric: 'Replicas', aggregation: 'Maximum', operator: 'LessThan', threshold: 1, severity: 0, dimensions: [] }
  { name: 'signin-stopped', text: 'No running copy of Keycloak', scope: keycloak.id, metricNamespace: apps, metric: 'Replicas', aggregation: 'Maximum', operator: 'LessThan', threshold: 1, severity: 0, dimensions: [] }
  { name: 'db-stopped', text: 'PostgreSQL does not answer', scope: postgres.id, metricNamespace: database, metric: 'is_db_alive', aggregation: 'Maximum', operator: 'LessThan', threshold: 1, severity: 0, dimensions: [] }
  { name: 'db-storage', text: 'PostgreSQL storage is over 80% full', scope: postgres.id, metricNamespace: database, metric: 'storage_percent', aggregation: 'Average', operator: 'GreaterThan', threshold: 80, severity: 2, dimensions: [] }
  { name: 'db-cpu', text: 'PostgreSQL processor use is over 85%', scope: postgres.id, metricNamespace: database, metric: 'cpu_percent', aggregation: 'Average', operator: 'GreaterThan', threshold: 85, severity: 3, dimensions: [] }
]

resource alerts 'Microsoft.Insights/metricAlerts@2018-03-01' = [for rule in rules: {
  name: 'dp-${short}-${rule.name}'
  location: 'global'
  properties: {
    description: rule.text
    severity: rule.severity
    enabled: true
    scopes: [rule.scope]
    evaluationFrequency: 'PT1M'
    windowSize: 'PT5M'
    criteria: {
      'odata.type': 'Microsoft.Azure.Monitor.SingleResourceMultipleMetricCriteria'
      allOf: [{
        criterionType: 'StaticThresholdCriterion'
        name: rule.name
        metricNamespace: rule.metricNamespace
        metricName: rule.metric
        timeAggregation: rule.aggregation
        operator: rule.operator
        threshold: rule.threshold
        dimensions: rule.dimensions
      }]
    }
    actions: [{ actionGroupId: people.id }]
  }
}]

resource budget 'Microsoft.Consumption/budgets@2023-11-01' = {
  name: 'dp-${short}-monthly'
  properties: {
    category: 'Cost'
    amount: monthlyBudget
    timeGrain: 'Monthly'
    timePeriod: { startDate: budgetStart }
    notifications: {
      reached80: { enabled: true, operator: 'GreaterThan', threshold: 80, contactEmails: [alertEmail] }
      forecast100: { enabled: true, operator: 'GreaterThan', threshold: 100, thresholdType: 'Forecasted', contactEmails: [alertEmail] }
    }
  }
}
