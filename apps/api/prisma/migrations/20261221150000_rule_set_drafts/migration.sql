-- Epic 3, F3.2: a tenant admin may throw away an unpublished draft of the
-- approval rules. Published rule sets stay forever: reviews point to them.
GRANT DELETE ON approval_rule_sets TO dp_app;

CREATE FUNCTION app.keep_published_rule_sets() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'published' THEN
    RAISE EXCEPTION 'published approval rules can not be deleted'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN OLD;
END $$;
CREATE TRIGGER approval_rule_sets_keep_published BEFORE DELETE ON approval_rule_sets
  FOR EACH ROW EXECUTE FUNCTION app.keep_published_rule_sets();
