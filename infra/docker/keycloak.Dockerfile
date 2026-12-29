# Build context: the repository root.
FROM quay.io/keycloak/keycloak:26.8.3 AS builder
# Build options. KC_CACHE=local: one Keycloak instance; remove it to run several.
ENV KC_DB=postgres KC_HEALTH_ENABLED=true KC_METRICS_ENABLED=true KC_CACHE=local
RUN /opt/keycloak/bin/kc.sh build

FROM quay.io/keycloak/keycloak:26.8.3
COPY --from=builder /opt/keycloak/ /opt/keycloak/
# Made from the development realm by scripts/production-realm.mjs. It is
# imported only when the realm does not exist yet; ${...} values come from
# the environment.
COPY infra/keycloak/production/realm-delivery-platform.json /opt/keycloak/data/import/
EXPOSE 8080 9000
ENTRYPOINT ["/opt/keycloak/bin/kc.sh"]
CMD ["start", "--optimized", "--import-realm"]
