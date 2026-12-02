CREATE TABLE IF NOT EXISTS project_risk_reviews (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  risk_id varchar NOT NULL REFERENCES project_risks(id) ON DELETE CASCADE,
  reviewer_id varchar REFERENCES users(id) ON DELETE SET NULL,
  reviewer_name text NOT NULL,
  completed_at timestamptz NOT NULL DEFAULT now(),
  probability integer NOT NULL,
  impact integer NOT NULL,
  residual_probability integer,
  residual_impact integer,
  status varchar(50) NOT NULL,
  mitigation_strategy text,
  contingency_plan text,
  next_review_date date
);
CREATE INDEX IF NOT EXISTS project_risk_reviews_risk_completed_idx
  ON project_risk_reviews (risk_id, completed_at);
