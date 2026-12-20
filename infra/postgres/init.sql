-- Local development and CI only. Creates the database and its three roles.
--   dp_owner : owns the schema, runs migrations and the tenant set-up script
--   dp_app   : NOLOGIN group role the policies and grants are written for
--   dp_api   : the API's login, a member of dp_app (no BYPASSRLS, not owner)
-- In Azure the same roles are created by the platform team with real secrets.
CREATE ROLE dp_owner LOGIN PASSWORD 'dp_owner';
CREATE ROLE dp_app NOLOGIN;
CREATE ROLE dp_api LOGIN PASSWORD 'dp_api' IN ROLE dp_app;
CREATE DATABASE delivery_platform OWNER dp_owner;
