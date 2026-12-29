terraform {
  required_version = ">= 1.9"
  required_providers {
    ovh = {
      source  = "ovh/ovh"
      version = "~> 2.27"
    }
  }
}

# Credentials come from OVH_ENDPOINT, OVH_CLIENT_ID and OVH_CLIENT_SECRET.
provider "ovh" {}

variable "project_id" {
  type        = string
  description = "Public Cloud project ID"
}
variable "environment" {
  type    = string
  default = "production"
}
variable "region" {
  type        = string
  default     = "EU-WEST-PAR"
  description = "Region of the server and the private network"
}
variable "ssh_public_key" {
  type = string
}
variable "admin_cidrs" {
  type        = list(string)
  description = "Addresses that may use SSH, such as [\"203.0.113.10/32\"]"
}
variable "server_flavor" {
  type    = string
  default = "b3-8"
}
variable "database_plan" {
  type        = string
  default     = "production"
  description = "discovery (one node) for staging, production (two nodes) for production"
}
variable "database_flavor" {
  type        = string
  default     = "b3-8"
  description = "b3-4 is enough for discovery; production starts at b3-8"
}

locals {
  name = "dp-${var.environment}"
  cidr = "10.30.0.0/24"
}

# ------------------------------------------------------------ private network
resource "ovh_cloud_network_private_vrack" "main" {
  service_name = var.project_id
  name         = local.name
  region       = var.region
}

resource "ovh_cloud_network_private_vrack_subnet" "main" {
  service_name = var.project_id
  network_id   = ovh_cloud_network_private_vrack.main.id
  name         = local.name
  region       = var.region
  cidr         = local.cidr
  dhcp_enabled = true
}

# ------------------------------------------------------------ server
resource "ovh_cloud_security_group" "server" {
  service_name = var.project_id
  region       = var.region
  name         = "${local.name}-server"
  description  = "HTTP and HTTPS for everyone, SSH for the administrators"
  rule = concat(
    [for port in [80, 443] : {
      direction        = "INGRESS"
      ethernet_type    = "IPV4"
      protocol         = "TCP"
      port_range_min   = port
      port_range_max   = port
      remote_ip_prefix = "0.0.0.0/0"
      description      = "web"
    }],
    [for cidr in var.admin_cidrs : {
      direction        = "INGRESS"
      ethernet_type    = "IPV4"
      protocol         = "TCP"
      port_range_min   = 22
      port_range_max   = 22
      remote_ip_prefix = cidr
      description      = "ssh"
    }]
  )
}

resource "ovh_cloud_ssh_key" "admin" {
  service_name = var.project_id
  name         = "${local.name}-admin"
  public_key   = var.ssh_public_key
}

data "ovh_cloud_instance_flavors" "all" {
  service_name = var.project_id
  region       = var.region
}
data "ovh_cloud_instance_images" "all" {
  service_name = var.project_id
  region       = var.region
}

resource "ovh_cloud_instance" "server" {
  service_name       = var.project_id
  region             = var.region
  name               = "${local.name}-server"
  flavor_id          = one([for f in data.ovh_cloud_instance_flavors.all.flavors : f.id if f.name == var.server_flavor])
  image_id           = one([for i in data.ovh_cloud_instance_images.all.images : i.id if i.name == "Ubuntu 24.04"])
  ssh_key_name       = ovh_cloud_ssh_key.admin.name
  security_group_ids = [ovh_cloud_security_group.server.id]
  networks = [
    { auto_assign_public_ip = true },
    {
      network_id = ovh_cloud_network_private_vrack.main.id
      subnet_id  = ovh_cloud_network_private_vrack_subnet.main.id
    },
  ]
  lifecycle {
    # A new image would wipe the disk: rebuild on purpose, never by accident.
    ignore_changes = [image_id]
  }
}

# ------------------------------------------------------------ PostgreSQL, private only
resource "ovh_cloud_managed_database" "postgres" {
  service_name       = var.project_id
  engine             = "postgresql"
  description        = "${local.name}-postgres"
  region             = lower(var.region)
  version            = "16"
  plan               = var.database_plan
  flavor             = var.database_flavor
  nodes_count        = var.database_plan == "discovery" ? 1 : 2
  deletion_protected = var.environment == "production"
  backup             = { time = "02:00" }
  maintenance_window = { start_time_utc = "03:00" }
  network = {
    network_id     = ovh_cloud_network_private_vrack.main.id
    subnet_id      = ovh_cloud_network_private_vrack_subnet.main.id
    authorized_ips = { rules = [{ cidr = local.cidr, description = "private network" }] }
  }
}

data "ovh_cloud_managed_database_certificates" "postgres" {
  service_name = var.project_id
  engine       = "postgresql"
  service_id   = ovh_cloud_managed_database.postgres.id
}

output "server_networks" {
  value = ovh_cloud_instance.server.current_state.networks
}
output "database_endpoints" {
  value = ovh_cloud_managed_database.postgres.current_state.endpoints
}
output "database_ca" {
  value = data.ovh_cloud_managed_database_certificates.postgres.ca
}
