# ==============================================================================
# PROFIT BULL — TERRAFORM INFRASTRUCTURE FOR PERMANENT STATIC OUTBOUND IPv4
# ==============================================================================
# Architecture:
#   Cloud Run v2 -> Direct VPC Egress (ALL_TRAFFIC) [or Serverless VPC Connector]
#                -> Dedicated VPC + Regional Subnet (asia-south2 / Delhi)
#                -> Cloud Router -> Cloud NAT (MANUAL_ONLY)
#                -> ONE Permanently Reserved Static External IPv4 (prevent_destroy)
# ==============================================================================

terraform {
  required_version = ">= 1.5.0"

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = ">= 5.30.0"
    }
  }
}

provider "google" {
  project = var.project_id
  region  = var.region
}

locals {
  required_apis = toset([
    "run.googleapis.com",
    "compute.googleapis.com",
    "vpcaccess.googleapis.com",
    "secretmanager.googleapis.com",
    "artifactregistry.googleapis.com",
  ])
}

resource "google_project_service" "enabled_apis" {
  for_each           = local.required_apis
  project            = var.project_id
  service            = each.value
  disable_on_destroy = false
}

# 1. Dedicated VPC Network & Regional Subnet
resource "google_compute_network" "profit_bull_vpc" {
  name                    = var.vpc_network_name
  auto_create_subnetworks = false
  depends_on              = [google_project_service.enabled_apis]
}

resource "google_compute_subnetwork" "profit_bull_subnet" {
  name                     = var.vpc_subnet_name
  ip_cidr_range            = var.vpc_subnet_cidr
  region                   = var.region
  network                  = google_compute_network.profit_bull_vpc.id
  private_ip_google_access = true
}

# Optional Serverless VPC Access Connector (default uses lower-latency Direct VPC Egress)
resource "google_vpc_access_connector" "profit_bull_connector" {
  count         = var.use_serverless_vpc_connector ? 1 : 0
  name          = var.vpc_connector_name
  region        = var.region
  network       = google_compute_network.profit_bull_vpc.name
  ip_cidr_range = var.vpc_connector_cidr
  min_instances = 2
  max_instances = 3
  depends_on    = [google_project_service.enabled_apis]
}

# 2. ONE Permanently Reserved Static External IPv4 (Protected Against Accidental Deletion)
resource "google_compute_address" "profit_bull_static_ip" {
  name         = var.static_ip_name
  region       = var.region
  address_type = "EXTERNAL"
  network_tier = "PREMIUM"
  description  = "Permanent static outbound IPv4 for Profit Bull Angel One SmartAPI whitelisting"

  lifecycle {
    prevent_destroy = true
  }

  depends_on = [google_project_service.enabled_apis]
}

# 3. Google Cloud Router + Cloud NAT Strictly Configured With MANUAL_ONLY Static IP
resource "google_compute_router" "profit_bull_router" {
  name    = var.router_name
  region  = var.region
  network = google_compute_network.profit_bull_vpc.id
}

resource "google_compute_router_nat" "profit_bull_nat" {
  name                               = var.nat_name
  router                             = google_compute_router.profit_bull_router.name
  region                             = var.region
  nat_ip_allocate_option             = "MANUAL_ONLY"
  nat_ips                            = [google_compute_address.profit_bull_static_ip.self_link]
  source_subnetwork_ip_ranges_to_nat = "ALL_SUBNETWORKS_ALL_IP_RANGES"

  log_config {
    enable = true
    filter = "ALL"
  }
}

# 4. Dedicated Cloud Run Runtime Service Account
resource "google_service_account" "profit_bull_run_sa" {
  account_id   = "${var.service_name}-run-sa"
  display_name = "Profit Bull Cloud Run Backend Service Account"
  depends_on   = [google_project_service.enabled_apis]
}

# 5. Google Cloud Run v2 Backend Service Routed 100% Through Cloud NAT (ALL_TRAFFIC)
resource "google_cloud_run_v2_service" "profit_bull_backend" {
  name     = var.service_name
  location = var.region
  ingress  = "INGRESS_TRAFFIC_ALL"

  template {
    service_account = google_service_account.profit_bull_run_sa.email

    scaling {
      min_instance_count = var.min_instances
      max_instance_count = var.max_instances
    }

    vpc_access {
      egress = "ALL_TRAFFIC"

      dynamic "network_interfaces" {
        for_each = var.use_serverless_vpc_connector ? [] : [1]
        content {
          network    = google_compute_network.profit_bull_vpc.name
          subnetwork = google_compute_subnetwork.profit_bull_subnet.name
        }
      }

      connector = var.use_serverless_vpc_connector ? google_vpc_access_connector.profit_bull_connector[0].id : null
    }

    containers {
      image = var.container_image

      ports {
        container_port = 3000
      }

      resources {
        limits = {
          cpu    = var.cpu_limit
          memory = var.memory_limit
        }
      }

      env {
        name  = "NODE_ENV"
        value = "production"
      }
      env {
        name  = "GCP_REGION"
        value = var.region
      }
      env {
        name  = "ANGEL_RESERVED_STATIC_IP"
        value = google_compute_address.profit_bull_static_ip.address
      }
      env {
        name  = "ANGEL_REGISTERED_STATIC_IP"
        value = google_compute_address.profit_bull_static_ip.address
      }
      env {
        name  = "ANGEL_PUBLIC_IP"
        value = google_compute_address.profit_bull_static_ip.address
      }
      env {
        name  = "VPC_NETWORK"
        value = google_compute_network.profit_bull_vpc.name
      }
      env {
        name  = "VPC_SUBNET"
        value = google_compute_subnetwork.profit_bull_subnet.name
      }
      env {
        name  = "VPC_CONNECTOR"
        value = var.use_serverless_vpc_connector ? google_vpc_access_connector.profit_bull_connector[0].name : ""
      }
      env {
        name  = "VPC_EGRESS_MODE"
        value = "ALL_TRAFFIC"
      }
      env {
        name  = "CLOUD_ROUTER_NAME"
        value = google_compute_router.profit_bull_router.name
      }
      env {
        name  = "CLOUD_NAT_NAME"
        value = google_compute_router_nat.profit_bull_nat.name
      }
      env {
        name  = "CLOUD_NAT_ALLOCATION_MODE"
        value = "MANUAL_ONLY"
      }
      env {
        name  = "CLOUD_NAT_STATIC_IP_RESOURCE"
        value = google_compute_address.profit_bull_static_ip.name
      }

      # Server-side Secret Manager bindings (never exposed in frontend code)
      dynamic "env" {
        for_each = var.secret_env_bindings
        content {
          name = env.key
          value_source {
            secret_key_ref {
              secret  = env.value
              version = "latest"
            }
          }
        }
      }
    }
  }

  depends_on = [
    google_compute_router_nat.profit_bull_nat,
    google_project_service.enabled_apis,
  ]
}

resource "google_cloud_run_v2_service_iam_member" "public_invoker" {
  count    = var.allow_unauthenticated ? 1 : 0
  project  = var.project_id
  location = var.region
  name     = google_cloud_run_v2_service.profit_bull_backend.name
  role     = "roles/run.invoker"
  member   = "allUsers"
}
