variable "project_id" {
  description = "Google Cloud Project ID where Profit Bull is deployed"
  type        = string
}

variable "region" {
  description = "Google Cloud region for Static IPv4, VPC Subnet, Cloud NAT, and Cloud Run (default: asia-south2 Delhi)"
  type        = string
  default     = "asia-south2"
}

variable "service_name" {
  description = "Cloud Run service name for Profit Bull"
  type        = string
  default     = "profit-bull"
}

variable "container_image" {
  description = "Container image URI in Artifact Registry (e.g., asia-south2-docker.pkg.dev/<project>/profit-bull/profit-bull:latest)"
  type        = string
}

variable "vpc_network_name" {
  description = "Dedicated VPC network name"
  type        = string
  default     = "profit-bull-vpc"
}

variable "vpc_subnet_name" {
  description = "Dedicated regional VPC subnet name"
  type        = string
  default     = "profit-bull-subnet"
}

variable "vpc_subnet_cidr" {
  description = "IPv4 CIDR range for the regional VPC subnet"
  type        = string
  default     = "10.8.0.0/24"
}

variable "use_serverless_vpc_connector" {
  description = "Set true to use a Serverless VPC Access Connector instead of Direct VPC Egress (default: false = Direct VPC Egress)"
  type        = bool
  default     = false
}

variable "vpc_connector_name" {
  description = "Serverless VPC Access Connector name (only used when use_serverless_vpc_connector = true)"
  type        = string
  default     = "profit-bull-vpc-conn"
}

variable "vpc_connector_cidr" {
  description = "Dedicated /28 CIDR for Serverless VPC Access Connector"
  type        = string
  default     = "10.9.0.0/28"
}

variable "static_ip_name" {
  description = "GCP resource name for the permanently reserved Static External IPv4"
  type        = string
  default     = "profit-bull-angel-static-ip"
}

variable "router_name" {
  description = "Google Cloud Router name"
  type        = string
  default     = "profit-bull-nat-router"
}

variable "nat_name" {
  description = "Google Cloud NAT gateway name"
  type        = string
  default     = "profit-bull-cloud-nat"
}

variable "min_instances" {
  description = "Minimum Cloud Run instances"
  type        = number
  default     = 1
}

variable "max_instances" {
  description = "Maximum Cloud Run instances"
  type        = number
  default     = 5
}

variable "cpu_limit" {
  description = "Cloud Run container CPU limit"
  type        = string
  default     = "2"
}

variable "memory_limit" {
  description = "Cloud Run container memory limit"
  type        = string
  default     = "1Gi"
}

variable "allow_unauthenticated" {
  description = "Allow public HTTPS access to the web app & API (auth enforced in Express)"
  type        = bool
  default     = true
}

variable "secret_env_bindings" {
  description = "Map of Cloud Run environment variable name -> Secret Manager secret ID (e.g., ANGEL_API_KEY, ADMIN_PASSCODE, DEPLOY_VERIFY_TOKEN)"
  type        = map(string)
  default     = {}
}
