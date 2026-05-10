# Infrastructure as Code - Pulumi Configuration

## Overview

This directory contains the complete Infrastructure-as-Code configuration for the Webco real estate platform on Azure, written in TypeScript using Pulumi.

## Architecture Components

### 1. **Networking**
- **Virtual Network (VNet)** - 10.0.0.0/16 CIDR block
- **Database Subnet** - 10.0.1.0/24 with PostgreSQL delegation
- **Private endpoints** - PostgreSQL isolated from public internet

### 2. **Data Layer**
- **PostgreSQL Flexible Server** - Version 14, Burstable tier (B_Standard_B1ms)
  - 7-day backup retention
  - Database: `cms_db`
  - Network: Private subnet with delegation
  - HA: Disabled for dev (enable for production SLA)
- **Blob Storage** - Standard LRS account
  - Container: `media-assets` (private, no public access)
  - Used by Directus for file/image uploads

### 3. **Caching**
- Not included in base IaC (add Azure Cache for Redis in production)
- Reference: Docker Compose uses local Redis; migrate to managed service at scale

### 4. **Application Hosting**
- **Container Apps Environment** - Managed Kubernetes alternative
- **Container App (Directus)** - Auto-scaling 1-5 replicas
  - Ingress: Public HTTPS endpoint
  - Health checks: Built-in
  - Environment: Sourced from Key Vault secrets

### 5. **Secrets Management**
- **Key Vault** - Standard SKU with soft delete enabled
  - `postgres-connection-string` - Full connection details
  - `directus-secret-key` - Application encryption key
  - `storage-account-key` - Blob Storage access

## Deployment Guide

### Prerequisites

```bash
# Install Node.js 18+
# Install Pulumi CLI: https://www.pulumi.com/docs/install/

# Install dependencies
npm install

# Login to Pulumi backend (requires account or local backend)
pulumi login  # or: pulumi login --local-server
```

### Configure Azure Access

```bash
# Method 1: Interactive Azure Login
az login
pulumi config set azure:location australiaeast

# Method 2: Service Principal (CI/CD)
az ad sp create-for-rbac --name pulumi-webco
# Use output to set:
pulumi config set azure:clientId <CLIENT_ID>
pulumi config set azure:clientSecret <CLIENT_SECRET>
pulumi config set azure:tenantId <TENANT_ID>
```

### Deploy

```bash
# Create stack (first time)
pulumi stack init dev

# Preview changes (no risk)
pulumi preview

# Deploy infrastructure
pulumi up

# View outputs
pulumi stack output resourceGroupName
pulumi stack output postgresqlServerName
pulumi stack output keyVaultUri
```

## Key Design Decisions

### Why Burstable PostgreSQL Tier?
- Development/test environments don't need General Purpose (B1ms = ~$20/month)
- Bursts to full performance when needed
- Easy vertical scale to General Purpose for production

### Why 7-Day Backups?
- 7 days = standard PITR window for compliance
- Longer retention available at higher cost tier
- Geo-redundancy disabled for dev (enable for production)

### Why Private Subnet for Database?
- PostgreSQL only accessible from Container Apps
- No internet-exposed endpoint
- Network isolation per Azure security best practices

### Stateless Container Apps
- All state externalizes: DB (PostgreSQL), Cache (Redis), Files (Blob)
- Enables instant scaling without session loss
- Replicas can be terminated/restarted without data loss

## Outputs

The configuration exposes:
- `resourceGroupName` - Primary resource group
- `storageAccountName` - Blob Storage account
- `postgresqlServerName` - PostgreSQL FQDN
- `keyVaultUri` - Key Vault endpoint
- `directusUrl` - Public application URL

Access via:
```bash
pulumi stack output <output-name>
```

## Networking

### Private Access Pattern
```
Container App → Virtual Network
              → Private Subnet (10.0.1.0/24)
              → PostgreSQL (private endpoint)
              
External → Load Balancer → Container App (public ingress)
                        → Application logic
                        → Blob Storage (SAS tokens in Key Vault)
```

### Security
- PostgreSQL: Private subnet, no public IP
- Storage: Anonymous access disabled, SAS tokens required
- Key Vault: RBAC-based access, managed identity for Container App
- Network: NSGs on subnets (default: deny all, allow app-specific flows)

## Updating Configuration

### Scale Container Apps
```typescript
// In main.ts, find 'scale' property and update:
scale: {
  minReplicas: 2,      // Minimum concurrent
  maxReplicas: 10,     // Maximum under load
}
```

### Add Geo-Redundancy to PostgreSQL
```typescript
backup: {
  backupRetentionDays: 7,
  geoRedundantBackup: "Enabled",  // Change to Enabled
}
```

### Enable High Availability
```typescript
highAvailability: {
  mode: "ZoneRedundant",  // Zone redundancy for production
}
```

Then redeploy:
```bash
pulumi up
```

## Costs

### Monthly Estimate (dev stack)
- PostgreSQL Flexible Server (B1ms): ~$20
- Container Apps (1-2 replicas @ 0.5 CPU, 1GB): ~$35
- Blob Storage (10GB): ~$0.23
- Key Vault: ~$0.60 (operations-based)
- **Total: ~$56/month**

### Production (high availability)
- PostgreSQL (General Purpose, 2-vcpu, HA): ~$150
- Container Apps (3-5 replicas, 1 CPU, 2GB): ~$100
- Azure Cache for Redis (Premium, 1GB): ~$50
- **Total: ~$300+/month**

## Troubleshooting

### "Authentication failed"
```bash
# Verify Azure login
az account show

# Re-login if needed
az login
```

### "Virtual Network delegation failed"
- PostgreSQL delegation requires explicit subnet configuration
- Already handled in main.ts; if error persists, check for subnet conflicts

### "Container App ingress not accessible"
- Wait 2-3 minutes for DNS propagation
- Check health check status: `pulumi stack output directusUrl`
- Verify container logs: `az containerapp logs show ...`

## Next Steps

1. **Add Monitoring:** Azure Monitor + Application Insights integration
2. **Add Disaster Recovery:** Geo-redundancy, backups to secondary region
3. **Add Cost Optimization:** Reserved Instances, Spot containers
4. **Add Development Environment Parity:** Bicep alternative for teams preferring ARM templates

## Files

- `main.ts` - Complete infrastructure definition
- `Pulumi.yaml` - Stack metadata
- `package.json` - Dependencies (Pulumi SDK)
- `tsconfig.json` - TypeScript configuration

## References

- [Pulumi Azure Native Docs](https://www.pulumi.com/registry/packages/azure-native/)
- [Container Apps Overview](https://learn.microsoft.com/azure/container-apps/overview)
- [PostgreSQL Flexible Server](https://learn.microsoft.com/azure/postgresql/flexible-server/)
- [Azure Key Vault Best Practices](https://learn.microsoft.com/azure/key-vault/general/best-practices)
