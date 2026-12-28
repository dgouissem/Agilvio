# Development architecture

How the four development environments are put together, and which one to choose.

## The same six processes everywhere

| Process | Address | Native | With Docker |
|---|---|---|---|
| Web app (`ng serve`) | http://localhost:4200 | Node on your machine | `web` container |
| API (`nest start --watch`) | http://localhost:3000/api/v1 | Node on your machine | `api` container |
| API debugger | `localhost:9229` | with `--debug` | always on |
| Keycloak | http://localhost:8080 | Java 21 and the Keycloak archive | `keycloak` container |
| PostgreSQL 16 | `localhost:5432` | installed service | `postgres` container |
| Azurite (Blob Storage stand-in) | http://localhost:10000 | npm package | `azurite` container |
| Mailpit (catches every email) | http://localhost:8025, SMTP on 1025 | one program | `mailpit` container |

The addresses never change, so the code, the realm file and the test data work in each environment. **Run only one environment at a time**, because they use the same ports.

## Which one to choose

| | [Windows native](../development/01-windows-native.md) | [Linux native](../development/02-linux-native.md) | [Linux + Docker](../development/03-linux-docker.md) | [Windows + Docker](../development/04-windows-docker.md) |
|---|---|---|---|---|
| To install | 6 programs | 5 programs | Docker, and Node for option A | Docker Desktop, WSL 2 |
| First start | 45 to 60 min | 30 to 45 min | 10 to 15 min | 20 to 30 min |
| File watching and speed | Good | Best | Best on Linux | Good, if the code is inside WSL |
| API tests | Need a workaround | Yes | Yes | Yes |
| Same versions as CI | By hand | By hand | Yes | Yes |

The times are estimates for a developer who has not done it before.

**Recommended: Linux with Docker, option A.** The four services run in containers and Node runs on your machine. It starts fastest, debugging needs nothing special, and the versions of PostgreSQL and Keycloak are fixed in the repository. On Windows, do the same inside WSL 2.

## Option A: services in containers, Node on the machine

```mermaid
flowchart LR
  subgraph machine[Your machine]
    W[ng serve :4200]
    A[nest start :3000]
  end
  subgraph docker[infra/docker-compose.yml]
    P[(postgres :5432)]
    K[keycloak :8080]
    Z[azurite :10000]
    M[mailpit :8025 / :1025]
  end
  A --> P & K & Z & M
  K --> M
```

## Option B: everything in containers

```mermaid
flowchart LR
  subgraph docker[infra/docker-compose.dev.yml]
    subgraph local["'local' container: one shared network address"]
      A[api :3000 / :9229]
      K[keycloak :8080]
      Z[azurite :10000]
      M[mailpit :8025]
    end
    W[web :4200]
    P[(postgres :5432)]
    S[setup: runs, then stops]
  end
  A --> P
  S --> P
```

Two addresses are used both by the browser and by the API: the realm (`http://localhost:8080/...`) and the storage account (`http://127.0.0.1:10000/...`). On your machine they mean the same place. In a normal container network they don't, because `localhost` is the container itself. The `local` container solves this without changing any code: it owns one network address and publishes its ports, and the four containers share it.

## Settings per environment

| | Development | Test (automatic) | Staging | Production |
|---|---|---|---|---|
| `NODE_ENV` | not set | not set | `production` | `production` |
| Settings from | `apps/api/.env` or the Compose file | `apps/api/vitest.config.ts` | Key vault or files on the server | Key vault or files on the server |
| Database | `delivery_platform` | `delivery_platform_test`, recreated at each run | Own server | Own server |
| Azure DevOps, Jira, GitHub, AI | Stand-ins (`fake`) | Stand-ins | Real test accounts, or off | Real |
| File scan | `skip` | stand-in store | `defender` | `defender` |
| Test users `alice` and `bob` | Yes | No | **Never** | **Never** |

Staging uses `NODE_ENV=production` on purpose: the [production checks](01-application-architecture.md#production-checks) must also pass there.

## References

- [NestJS CLI](https://docs.nestjs.com/cli/usages) · [Angular CLI](https://angular.dev/tools/cli) · [Docker Compose networking](https://docs.docker.com/compose/how-tos/networking/) · [Azurite](https://learn.microsoft.com/azure/storage/common/storage-use-azurite)
