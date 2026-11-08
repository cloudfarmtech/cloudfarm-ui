import { Ec2CredentialsSection } from "./Ec2CredentialsSection";

// EC2 credentials — S3/EC2-compatible access + secret key pairs. The secret is
// re-fetchable, so it surfaces at rest via SecretField (never a one-time panel).
// Flat table keyed by the access key; no-form server-generated create;
// per-row delete. User-scoped (getSession().user.id), DIRECT to Keystone.
export default function SettingsEc2Page() {
  return <Ec2CredentialsSection />;
}
