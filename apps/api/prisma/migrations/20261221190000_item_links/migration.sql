-- US-414: other links between items, besides the parent links of the forms.
-- Hand-written (see PR 13).

SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', false);

CREATE TABLE "item_links" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "from_item_id" UUID NOT NULL,
    "to_item_id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "item_links_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "item_links_from_item_id_to_item_id_type_key" ON "item_links"("from_item_id", "to_item_id", "type");
CREATE INDEX "item_links_tenant_id_to_item_id_idx" ON "item_links"("tenant_id", "to_item_id");

ALTER TABLE "item_links" ADD CONSTRAINT "item_links_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "item_links" ADD CONSTRAINT "item_links_tenant_id_from_item_id_fkey" FOREIGN KEY ("tenant_id", "from_item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "item_links" ADD CONSTRAINT "item_links_tenant_id_to_item_id_fkey" FOREIGN KEY ("tenant_id", "to_item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE item_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE item_links FORCE ROW LEVEL SECURITY;
CREATE POLICY item_links_tenant_isolation ON item_links
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());

ALTER TABLE item_links ADD CONSTRAINT item_links_known_type
  CHECK (type IN ('relates_to', 'depends_on', 'duplicates', 'replaces'));
ALTER TABLE item_links ADD CONSTRAINT item_links_not_self
  CHECK (from_item_id <> to_item_id);

-- Both ends belong to the same project.
CREATE FUNCTION app.check_item_link() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT project_id FROM items WHERE id = NEW.from_item_id)
     IS DISTINCT FROM (SELECT project_id FROM items WHERE id = NEW.to_item_id) THEN
    RAISE EXCEPTION 'linked items belong to different projects' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER item_links_same_project BEFORE INSERT ON item_links
  FOR EACH ROW EXECUTE FUNCTION app.check_item_link();

-- A link is added or removed, never rewritten.
REVOKE UPDATE ON item_links FROM dp_app;

SELECT set_config('app.tenant_id', '', false);
