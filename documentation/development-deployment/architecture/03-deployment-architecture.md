# Deployment architecture

What runs in staging and production, how a version gets there, and what the two cloud set-ups have in common. The steps are in the [Azure](../deployment/01-azure-deployment.md) and [OVHcloud](../deployment/02-ovhcloud-deployment.md) guides.

## The same four images in both clouds

| Image | From | Runs | Size here |
|---|---|---|---|
| `dp-web` | `web.Dockerfile` | Nginx with the compiled Angular app | 98 MB |
| `dp-api` | `api.Dockerfile`, target `runtime` | The API and its background jobs | 960 MB |
| `dp-tools` | `api.Dockerfile`, target `tools` | Migrations and operator scripts, then stops | 3.2 GB |
| `dp-keycloak` | `keycloak.Dockerfile` | Keycloak, built for PostgreSQL, with the production realm | 760 MB |

- Each image has the Git commit in its tag, never `latest`. So you always know what runs, and can go back.
- `dp-web` contains its environment's addresses: **one build per environment**. The other three are the same everywhere.
- Containers run without root and hold no secret.

## Rules that both set-ups follow

1. **Migrations run before the new version, as a separate step, with another database role.** The API never has the owner's password.
2. **A migration must also work with the version that is still running.** Add first, use later, remove in a later release. There is no "down" migration.
3. **At least one API copy always runs**, because the background jobs live in it.
4. **One Keycloak copy** at first. Its data is in PostgreSQL, so a restart loses nothing.
5. **The database has no public address**, and its certificate is checked.
6. **The browser reaches four places:** the web app, the API, Keycloak and, for downloads, Blob Storage.

```mermaid
sequenceDiagram
  participant P as Pipeline or operator
  participant R as Image registry
  participant J as Migration container
  participant D as PostgreSQL
  participant A as Apps
  P->>R: build and push (tag = commit)
  P->>J: run the migrations
  J->>D: as dp_owner
  alt a migration fails
    J-->>P: error: stop, the old version goes on
  else done
    P->>A: start the new version
    A-->>P: health checks
    P->>A: check the public addresses
  end
```

## Azure

Container Apps in a virtual network, PostgreSQL on a private subnet, managed identities instead of passwords wherever Azure allows it. Diagram and reasons: [Azure guide, step 1](../deployment/01-azure-deployment.md#1-what-you-will-have).

| Failure | What happens |
|---|---|
| One container | Restarted. In production another copy of the web app and API answers meanwhile; Keycloak is away for about a minute |
| One data centre (zone) | The containers start in another one. The database too, **if** high availability was turned on |
| A bad release | Unhealthy containers get no traffic; go back with the tag before |
| The region | Down until Azure is back, or until you rebuild elsewhere |

## OVHcloud

One server with Nginx and Docker, a managed PostgreSQL on a private network, and a small Azure part for attachments and company secrets. Diagram and reasons: [OVHcloud guide, step 1](../deployment/02-ovhcloud-deployment.md#1-what-you-will-have).

| Failure | What happens |
|---|---|
| One container | Restarted; away for some seconds, Keycloak for about a minute |
| The server | **Everything is down** until it restarts or is rebuilt |
| One database node | *Production* plan: the second node takes over. *Discovery*: down until repaired |
| A bad release | `deploy.sh` goes back by itself |
| The Azure part | The platform works, without attachments and without new tool connections |

## Environments

| | Development | Test | Staging | Production |
|---|---|---|---|---|
| Purpose | Write code | Automatic checks | Try the exact release | Real companies |
| Where | Your machine | CI, thrown away after each run | Cloud, smallest sizes | Cloud |
| Data | Two made-up companies | Made by the tests | Made up. **Never a copy of production** | Real |
| Addresses | `localhost` | `localhost` | `app.staging.example.com` | `app.example.com` |
| Secrets | Public development values | Same | Own set | Own set |
| Who deploys | You | Each pull request | Anyone on the team | After approval |
| Database backups | None | None | 7 days (Azure), 2 days (OVHcloud) | 35 days, 14 days |

Staging and production share nothing: other database, vault, registry, identities and Keycloak.

## Assumptions

- Pilot load: one to three companies, a few dozen people at once. In our rehearsal without load, the API used about 120 MB, Keycloak 685 MB and the web app 6 MB. Measure on staging before you grow.
- A few minutes of downtime are acceptable in the pilot. If not, turn on the database's high availability and don't use a single server.

## References

- [Azure reference: Container Apps](https://learn.microsoft.com/azure/container-apps/) · [Keycloak in production](https://www.keycloak.org/server/configuration-production) · [Prisma: deploying migrations](https://www.prisma.io/docs/orm/prisma-client/deployment/deploy-database-changes-with-prisma-migrate)
