# Azure or OVHcloud

## Recommendation

**Deploy the pilot and production on Microsoft Azure, with Container Apps in France Central (Paris).**

1. **The code already needs Azure.** Attachments, the virus scan and the companies' secrets work only with Blob Storage, Defender and Key Vault. On OVHcloud you would run two clouds.
2. **Less work each week.** No server to patch, watch or rebuild.
3. **It recovers better.** Several copies in several data centres, against one server.
4. **It fits the decision already made** for this project: Azure managed services, in the EU, in Paris.

**Choose OVHcloud if** a customer or a rule demands a European provider, or if a fixed and predictable price matters more than availability. For a true "European provider only" installation, first replace the three Azure functions in the code ([details](../deployment/02-ovhcloud-deployment.md#what-stays-on-azure-and-why)).

The containers are the same, so changing later means moving data and addresses, not rewriting the platform.

## Side by side

| Subject | Azure (as in our guide) | OVHcloud (as in our guide) | Better for this project |
|---|---|---|---|
| **Architecture** | Managed containers in a virtual network | One server with Docker, a private network, plus a small Azure part | Azure |
| **Application hosting** | Container Apps: health checks, versions, certificates included | Docker Compose, Nginx and Certbot, set up by you | Azure |
| **Database** | PostgreSQL 16, private, optional standby in another zone | PostgreSQL 16, private, two nodes in the *Production* plan | Equal |
| **Attachments** | Blob Storage with virus scan | Object Storage exists, but the code can't use it: Azure's is used | Azure |
| **Network** | Virtual network, network rules, private DNS | Private network, security group, `ufw` | Equal |
| **Security: identity** | Managed identities, almost no stored passwords | Passwords in protected files; the Azure secret ends each year | Azure |
| **Security: admin console** | Public; protected by password and second factor | Limited to your address by Nginx | OVHcloud |
| **Security: system updates** | Microsoft | You, mostly automatic | Azure |
| **Scaling** | More copies by themselves, 1 to 3 | A larger server, with a short stop | Azure |
| **Availability** | Three zones for the containers | One server: a single point of failure | Azure |
| **Monitoring** | Logs, metrics and alerts in one place | Put together from several tools | Azure |
| **Backup** | Up to 35 days, any second | 14 days in *Production*, 30 in *Enterprise* | Azure |
| **Recovery from a disaster** | Rebuild from templates; optional copy of backups in another region | Rebuild from Terraform and by hand | Azure |
| **Automation, CI/CD** | Full, without a stored password | Images automatic, deployment by one SSH command | Azure |
| **Work per month (our guess)** | 1 to 3 hours | 4 to 8 hours | Azure |
| **Cost, pilot production** | About EUR 200 to 290 | About USD 430, or about 210 with a cheaper database plan, not tested | Close |
| **Price clarity** | Many meters, depends on use | Mostly fixed | OVHcloud |
| **European ownership** | US company, data in Paris | French company, except the Azure part | OVHcloud |
| **Changing provider** | Containers and PostgreSQL are portable; templates are not | Very portable | OVHcloud |

## About the costs

- **Azure:** the project's own estimate from list prices of October and November 2026. Live prices could not be read while writing this. Check them in the [calculator](https://azure.microsoft.com/pricing/calculator/).
- **OVHcloud:** [public list](https://www.ovhcloud.com/en/public-cloud/prices/) of 28 December 2026, US dollars, without VAT. The parts are in the [guide](../deployment/02-ovhcloud-deployment.md#16-growth-and-cost).
- The two are not exactly comparable: OVHcloud's figure has a two-node database, and Azure's pilot estimate starts with one.
- **Your time counts.** A few more hours of care per month cost more than the difference between the two bills.
- SMTP, AI provider and domain name come on top, and are the same for both.

## What would change the recommendation

| If this happens | Then |
|---|---|
| Customers require a provider without US ownership | Add the missing storage, scanner and secret store, then OVHcloud. Scaleway, the project's named fallback, needs the same work |
| You need several servers on OVHcloud | Compare Managed Kubernetes with Azure again |
| You need a web application firewall | Azure Front Door or Application Gateway |
| The Azure bill passes your limit | First stop staging at night and reduce the logs, then compare |

## References

- [Azure Container Apps: reliability](https://learn.microsoft.com/azure/reliability/reliability-container-apps) · [Azure PostgreSQL: high availability](https://learn.microsoft.com/azure/postgresql/flexible-server/concepts-high-availability) · [OVHcloud regions](https://www.ovhcloud.com/en/public-cloud/regions-availability/) · [OVHcloud PostgreSQL](https://docs.ovhcloud.com/en/guides/public-cloud/databases/postgresql-capabilities)
