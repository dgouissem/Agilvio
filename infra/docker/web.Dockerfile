# Build context: the repository root. The addresses are compiled into the
# JavaScript, so build one web image per environment.
#   docker build -f infra/docker/web.Dockerfile \
#     --build-arg API_ORIGIN=https://api.example.com \
#     --build-arg AUTH_ORIGIN=https://auth.example.com -t dp-web:local .
FROM node:22-bookworm-slim AS build
ARG API_ORIGIN
ARG AUTH_ORIGIN
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/
COPY apps/api/package.json apps/api/
# --ignore-scripts: only the API has a postinstall step the web app doesn't need.
RUN npm ci -w apps/web --ignore-scripts --no-audit --no-fund
COPY apps/web apps/web
# 1. Point the app at this environment (apps/web/src/app/app-settings.ts).
# 2. Turn off inlined critical CSS: it adds an inline onload handler that a
#    strict Content Security Policy blocks, and the page would stay unstyled.
RUN test -n "$API_ORIGIN" && test -n "$AUTH_ORIGIN" \
 && sed -i "s#http://localhost:3000#${API_ORIGIN}#; s#http://localhost:8080#${AUTH_ORIGIN}#" apps/web/src/app/app-settings.ts \
 && grep -q "'${API_ORIGIN}/api/v1'" apps/web/src/app/app-settings.ts \
 && grep -q "'${AUTH_ORIGIN}/realms/delivery-platform'" apps/web/src/app/app-settings.ts \
 && node -e "const f='apps/web/angular.json',fs=require('fs'),j=JSON.parse(fs.readFileSync(f));j.projects.web.architect.build.configurations.production.optimization={scripts:true,fonts:true,styles:{minify:true,inlineCritical:false}};fs.writeFileSync(f,JSON.stringify(j,null,2))" \
 && npm run build -w apps/web

FROM nginxinc/nginx-unprivileged:stable-alpine AS runtime
ARG API_ORIGIN
ARG AUTH_ORIGIN
ENV API_ORIGIN=$API_ORIGIN AUTH_ORIGIN=$AUTH_ORIGIN
# The image fills in ${API_ORIGIN} and ${AUTH_ORIGIN} when it starts.
ENV NGINX_ENVSUBST_FILTER="^(API|AUTH)_ORIGIN$"
COPY infra/docker/nginx.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /app/apps/web/dist/web/browser /usr/share/nginx/html
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=3s --retries=5 CMD wget -q -O /dev/null http://127.0.0.1:8080/healthz || exit 1
