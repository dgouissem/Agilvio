-- Staging and production: creates the roles and the two databases on a managed
-- PostgreSQL 16 server. Run it once with psql 15 or later, as the server's
-- administrator (it needs CREATEROLE and CREATEDB, not superuser).
-- Safe to run again: it then only sets the passwords.
--   dp_owner    : owns the platform's schema, runs migrations and operator scripts
--   dp_app      : NOLOGIN group the row-level-security policies are written for
--   dp_api      : the API's login, a member of dp_app
--   dp_keycloak : owns Keycloak's own database
\set ON_ERROR_STOP on
\getenv owner_password DP_OWNER_PASSWORD
\getenv api_password DP_API_PASSWORD
\getenv keycloak_password DP_KEYCLOAK_PASSWORD

SELECT format('CREATE ROLE %I %s', name, kind)
  FROM (VALUES ('dp_owner', 'LOGIN'), ('dp_app', 'NOLOGIN'), ('dp_api', 'LOGIN'), ('dp_keycloak', 'LOGIN')) AS r(name, kind)
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r.name) \gexec

ALTER ROLE dp_owner PASSWORD :'owner_password';
ALTER ROLE dp_api PASSWORD :'api_password';
ALTER ROLE dp_keycloak PASSWORD :'keycloak_password';
GRANT dp_app TO dp_api;

-- PostgreSQL 16: an administrator who is not superuser must be able to act as
-- a role before it can make that role the owner of a database.
GRANT dp_owner, dp_keycloak TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;

SELECT format('CREATE DATABASE %I OWNER %I', db, owner)
  FROM (VALUES ('delivery_platform', 'dp_owner'), ('keycloak', 'dp_keycloak')) AS d(db, owner)
 WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = d.db) \gexec

REVOKE CONNECT ON DATABASE delivery_platform, keycloak FROM PUBLIC;
GRANT CONNECT ON DATABASE delivery_platform TO dp_api;
