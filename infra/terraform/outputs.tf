output "reserved_static_outbound_ip" {
  description = "Single permanently reserved Google Cloud Static External IPv4 address for Angel One SmartAPI whitelisting"
  value       = google_compute_address.profit_bull_static_ip.address
}

output "cloud_run_service_url" {
  description = "Deployed Profit Bull Google Cloud Run HTTPS URL"
  value       = google_cloud_run_v2_service.profit_bull_backend.uri
}

output "cloud_nat_status_summary" {
  description = "Provisioned VPC, Cloud Router, and MANUAL_ONLY Cloud NAT configuration summary"
  value = {
    region              = var.region
    vpc_network         = google_compute_network.profit_bull_vpc.name
    vpc_subnet          = google_compute_subnetwork.profit_bull_subnet.name
    vpc_egress_mode     = "ALL_TRAFFIC"
    routing_type        = var.use_serverless_vpc_connector ? "SERVERLESS_VPC_CONNECTOR" : "DIRECT_VPC_EGRESS"
    cloud_router        = google_compute_router.profit_bull_router.name
    cloud_nat           = google_compute_router_nat.profit_bull_nat.name
    nat_allocation_mode = google_compute_router_nat.profit_bull_nat.nat_ip_allocate_option
    static_ip_resource  = google_compute_address.profit_bull_static_ip.name
    reserved_static_ip  = google_compute_address.profit_bull_static_ip.address
  }
}

output "post_deploy_verification_command" {
  description = "Run this command after terraform apply to verify the live backend outbound IP"
  value       = "PROJECT_ID=${var.project_id} REGION=${var.region} SERVICE_NAME=${var.service_name} SERVICE_URL=${google_cloud_run_v2_service.profit_bull_backend.uri} DEPLOY_VERIFY_TOKEN=<your-token> bash infra/verify-static-ip.sh"
}
