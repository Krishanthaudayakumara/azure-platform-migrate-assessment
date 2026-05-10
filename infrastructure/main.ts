import * as pulumi from "@pulumi/pulumi";
import * as azure from "@pulumi/azure-native";

// Configuration
const config = new pulumi.Config();
const environment = config.get("environment") || "dev";
const location = "australiaeast";
const resourcePrefix = `webco-${environment}`;

// Resource Group
const resourceGroup = new azure.resources.ResourceGroup(`${resourcePrefix}-rg`, {
  location: location,
});

// Virtual Network and Subnet (for private PostgreSQL connection) - DEFINE FIRST
const vnet = new azure.network.VirtualNetwork(`${resourcePrefix}-vnet`, {
  resourceGroupName: resourceGroup.name,
  location: location,
  addressSpace: {
    addressPrefixes: ["10.0.0.0/16"],
  },
});

const subnet = new azure.network.Subnet(`${resourcePrefix}-db-subnet`, {
  resourceGroupName: resourceGroup.name,
  virtualNetworkName: vnet.name,
  addressPrefix: "10.0.1.0/24",
  delegations: [
    {
      name: "delegation",
      serviceName: "Microsoft.DBforPostgreSQL/flexibleServers",
    },
  ],
});

// Storage Account for Blob Storage
const storageAccount = new azure.storage.StorageAccount(
  `${resourcePrefix}storage`,
  {
    resourceGroupName: resourceGroup.name,
    location: location,
    sku: {
      name: "Standard_LRS",
    },
    kind: "StorageV2",
  }
);

// Blob Storage Container for media assets
const mediaContainer = new azure.storage.BlobContainer(
  "media-assets",
  {
    resourceGroupName: resourceGroup.name,
    accountName: storageAccount.name,
    containerName: "media-assets",
    publicAccess: "None", // Private by default for security
  }
);

// PostgreSQL Flexible Server
const postgresPassword = pulumi.secret("CHANGE_ME_PRODUCTION");
const postgresqlServer = new azure.dbforpostgresql.Server(
  `${resourcePrefix}-cms-db`,
  {
    resourceGroupName: resourceGroup.name,
    location: location,
    sku: {
      name: "Standard_B1ms",
      tier: "Burstable",
    },
    storage: {
      storageSizeGB: 32,
    },
    version: "14",
    administratorLogin: "directusadmin",
    administratorLoginPassword: postgresPassword,
    backup: {
      backupRetentionDays: 7,
      geoRedundantBackup: "Disabled",
    },
    network: {
      delegatedSubnetResourceId: subnet.id,
    },
    highAvailability: {
      mode: "Disabled", // Enable in production with SLA requirement
    },
  }
);

// PostgreSQL Database
const cmsDatabase = new azure.dbforpostgresql.Database(
  "cms_db",
  {
    resourceGroupName: resourceGroup.name,
    serverName: postgresqlServer.name,
    databaseName: "cms_db",
    charset: "UTF8",
    collation: "en_US.utf8",
  }
);

// Key Vault
const keyvault = new azure.keyvault.Vault(`${resourcePrefix}-kv`, {
  resourceGroupName: resourceGroup.name,
  location: location,
  properties: {
    tenantId: azure.authorization
      .getClientConfig()
      .then((config: any) => config.tenantId),
    sku: {
      name: "standard",
      family: "A",
    },
    accessPolicies: [], // Managed through RBAC in production
    enableSoftDelete: true,
    softDeleteRetentionInDays: 90,
  },
});

// Key Vault Secrets (example references - no real values)
const postgresConnectionSecret = new azure.keyvault.Secret(
  "postgres-connection-string",
  {
    resourceGroupName: resourceGroup.name,
    vaultName: keyvault.name,
    secretName: "postgres-connection-string",
    properties: {
      value: pulumi.interpolate`postgresql://directusadmin:${postgresPassword}@${postgresqlServer.fullyQualifiedDomainName}:5432/cms_db`,
    },
  }
);

const directusSecretKey = new azure.keyvault.Secret("directus-secret-key", {
  resourceGroupName: resourceGroup.name,
  vaultName: keyvault.name,
  secretName: "directus-secret-key",
  properties: {
    value: "change_me_in_production_use_openssl_rand_hex_32",
  },
});

const storageAccessKey = new azure.keyvault.Secret(
  "storage-account-key",
  {
    resourceGroupName: resourceGroup.name,
    vaultName: keyvault.name,
    secretName: "storage-account-key",
    properties: {
      value: pulumi.secret(
        storageAccount.primaryEndpoints.apply(
          (endpoints) => endpoints.blob || ""
        )
      ),
    },
  }
);

// Container Apps Environment
const containerAppsEnvironment = new azure.app.ManagedEnvironment(
  `${resourcePrefix}-cae`,
  {
    resourceGroupName: resourceGroup.name,
    location: location,
  }
);

const directusApp = new azure.app.ContainerApp(
  `${resourcePrefix}-directus`,
  {
    resourceGroupName: resourceGroup.name,
    location: location,
    managedEnvironmentId: containerAppsEnvironment.id,
    configuration: {
      ingress: {
        external: true,
        targetPort: 8055,
        transport: "auto",
      },
      registries: [
        {
          server: "docker.io",
          username: "YOUR_DOCKER_USERNAME", // Use Key Vault reference in production
        },
      ],
    },
    template: {
      containers: [
        {
          name: "directus",
          image: "directus/directus:latest",
          resources: {
            cpu: 0.5,
            memory: "1Gi",
          },
          env: [
            { name: "DB_CLIENT", value: "postgres" },
            {
              name: "DB_HOST",
              value: postgresqlServer.fullyQualifiedDomainName,
            },
            { name: "DB_PORT", value: "5432" },
            { name: "DB_DATABASE", value: "cms_db" },
            { name: "DB_USER", value: "directusadmin" },
            // In production: use Key Vault references
            { name: "STORAGE_LOCATIONS", value: "azure" },
            {
              name: "STORAGE_AZURE_DRIVER",
              value: "azure",
            },
            {
              name: "STORAGE_AZURE_CONTAINER",
              value: "media-assets",
            },
          ],
        },
      ],
      scale: {
        minReplicas: 1,
        maxReplicas: 5, // Auto-scale to handle traffic spikes
      },
    },
  }
);

// Outputs
export const resourceGroupName = resourceGroup.name;
export const storageAccountName = storageAccount.name;
export const postgresqlServerName = postgresqlServer.fullyQualifiedDomainName;
export const keyVaultUri = keyvault.properties.apply((p: any) => p.vaultUri);
export const directusUrl = directusApp.configuration.apply(
  (config: any) =>
    config?.ingress?.fqdn || "https://directus.example.com"
);
