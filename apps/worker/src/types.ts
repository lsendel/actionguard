export interface Env {
  actionguard_db: D1Database;
  actionguard_evidence: R2Bucket;
  ADMIN_API_TOKEN?: string;
  RESEND_API_KEY?: string;
  ALERT_FROM_EMAIL?: string;
  STRIPE_SECRET_KEY?: string;
  ALLOW_TEST_CHECKOUT?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  ACTIONGUARD_VERSION?: {
    id?: string;
    tag?: string;
    timestamp?: string;
  };
}
