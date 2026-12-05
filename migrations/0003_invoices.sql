-- 0003_invoices.sql
-- Invoices issued by the admin after the deal is agreed with the customer over WhatsApp.
-- Payment happens outside the system; the admin records it manually ("Tandai Lunas").
--
-- Lifecycle: draft -> issued -> paid
--                     issued -> void
--            draft  -> (deleted)
-- An issued invoice is never edited commercially: a correction means voiding it and creating a new one.
-- "Overdue" is derived (status = 'issued' AND due_date < today), not stored.

CREATE TABLE invoices (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  inquiry_id            uuid NOT NULL REFERENCES inquiries (id) ON DELETE RESTRICT,
  quotation_id          uuid REFERENCES quotations (id) ON DELETE RESTRICT,
  -- Assigned when the invoice is issued, so deleted drafts never leave gaps in the numbering.
  invoice_number        text UNIQUE,
  public_token_hash     bytea UNIQUE,  -- SHA-256 of the random public token; raw token is never stored
  status                text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'issued', 'paid', 'void')),
  currency              char(3) NOT NULL DEFAULT 'IDR',
  issue_date            date,
  due_date              date,
  customer_name         text NOT NULL CHECK (length(btrim(customer_name)) > 0),
  company_name          text,
  whatsapp_number       text,
  email                 text,
  billing_address       text,
  notes                 text,
  payment_instructions  text,
  internal_note         text,   -- admin only, never returned by public endpoints
  subtotal              numeric(18, 2) NOT NULL DEFAULT 0 CHECK (subtotal >= 0),
  discount_total        numeric(18, 2) NOT NULL DEFAULT 0 CHECK (discount_total >= 0),
  tax_rate              numeric(5, 2) NOT NULL DEFAULT 0 CHECK (tax_rate >= 0 AND tax_rate <= 100),
  tax_amount            numeric(18, 2) NOT NULL DEFAULT 0 CHECK (tax_amount >= 0),
  shipping_cost         numeric(18, 2) NOT NULL DEFAULT 0 CHECK (shipping_cost >= 0),
  grand_total           numeric(18, 2) NOT NULL DEFAULT 0 CHECK (grand_total >= 0),
  issued_at             timestamptz,
  paid_at               date,
  payment_method        text CHECK (payment_method IS NULL OR payment_method IN ('bank_transfer', 'cash', 'other')),
  payment_reference     text,
  payment_note          text,
  payment_recorded_at   timestamptz,
  payment_recorded_by   uuid REFERENCES users (id) ON DELETE SET NULL,
  voided_at             timestamptz,
  void_reason           text,
  created_by            uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CHECK (status = 'draft' OR (invoice_number IS NOT NULL AND issued_at IS NOT NULL
                              AND issue_date IS NOT NULL AND due_date IS NOT NULL)),
  CHECK (due_date IS NULL OR issue_date IS NULL OR due_date >= issue_date),
  CHECK (status <> 'paid' OR (paid_at IS NOT NULL AND payment_method IS NOT NULL)),
  CHECK (status <> 'void' OR (voided_at IS NOT NULL AND void_reason IS NOT NULL))
);
-- One active (non-void) invoice per inquiry; a voided invoice can be replaced by a new one.
CREATE UNIQUE INDEX invoices_one_active_per_inquiry_uq ON invoices (inquiry_id) WHERE status <> 'void';
CREATE INDEX invoices_status_created_idx ON invoices (status, created_at DESC);
CREATE INDEX invoices_inquiry_idx ON invoices (inquiry_id, created_at DESC);
CREATE INDEX invoices_due_idx ON invoices (due_date) WHERE status = 'issued';
CREATE TRIGGER invoices_set_updated_at BEFORE UPDATE ON invoices
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE invoice_items (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id             uuid NOT NULL REFERENCES invoices (id) ON DELETE CASCADE,
  product_id             uuid REFERENCES products (id) ON DELETE SET NULL,
  product_name_snapshot  text NOT NULL CHECK (length(btrim(product_name_snapshot)) > 0),
  sku_snapshot           text,
  variant_name_snapshot  text,
  description            text,
  unit                   text,
  quantity               integer NOT NULL CHECK (quantity > 0),
  unit_price             numeric(18, 2) NOT NULL DEFAULT 0 CHECK (unit_price >= 0),
  discount_amount        numeric(18, 2) NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
  line_total             numeric(18, 2) NOT NULL DEFAULT 0 CHECK (line_total >= 0),
  sort_order             integer NOT NULL DEFAULT 0
);
CREATE INDEX invoice_items_invoice_idx ON invoice_items (invoice_id, sort_order);
