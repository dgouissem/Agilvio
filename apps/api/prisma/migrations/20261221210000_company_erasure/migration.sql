-- US-419: a pilot company's data can be deleted on request. Records that are
-- otherwise never changed or deleted (audit events, item history, published
-- approval rules) may be deleted only while the owner erases that whole
-- company: the erasure script sets app.erasing_tenant for its transaction.
-- The API's roles can never do it, whatever they set.

CREATE FUNCTION app.erasing(tid uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT coalesce(current_setting('app.erasing_tenant', true), '') = tid::text
     AND ((SELECT rolsuper FROM pg_roles WHERE rolname = current_user)
          OR NOT pg_has_role(current_user, 'dp_app', 'MEMBER'))
$$;

CREATE OR REPLACE FUNCTION app.forbid_audit_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND app.erasing(OLD.tenant_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'audit events can not be changed or deleted'
    USING ERRCODE = 'insufficient_privilege';
END $$;

CREATE OR REPLACE FUNCTION app.forbid_history_change() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND app.erasing(OLD.tenant_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'item history can not be changed or deleted'
    USING ERRCODE = 'insufficient_privilege';
END $$;

CREATE OR REPLACE FUNCTION app.lock_published_rule_parts() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  set_status "RuleSetStatus";
BEGIN
  IF TG_OP = 'DELETE' AND app.erasing(OLD.tenant_id) THEN
    RETURN OLD;
  END IF;
  SELECT status INTO set_status FROM approval_rule_sets
    WHERE id = COALESCE(NEW.rule_set_id, OLD.rule_set_id);
  IF set_status = 'published' THEN
    RAISE EXCEPTION 'published approval rules can not be changed'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$;

CREATE OR REPLACE FUNCTION app.keep_published_rule_sets() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'published' AND NOT app.erasing(OLD.tenant_id) THEN
    RAISE EXCEPTION 'published approval rules can not be deleted'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN OLD;
END $$;

-- The company row itself, last.
CREATE POLICY tenants_owner_erase ON tenants FOR DELETE TO dp_owner
  USING (app.erasing(id));

GRANT EXECUTE ON FUNCTION app.erasing(uuid) TO dp_app;
