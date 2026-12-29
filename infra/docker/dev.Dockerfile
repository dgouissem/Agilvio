# Development image: Node with the source mounted, not copied.
FROM node:24-bookworm
WORKDIR /workspace
# Named volumes take the ownership of these folders the first time they are used.
RUN mkdir -p node_modules apps/api/node_modules apps/web/node_modules apps/web/.angular \
 && chown -R node:node /workspace
USER node
