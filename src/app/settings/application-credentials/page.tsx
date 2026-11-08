import { ApplicationCredentialsSection } from "./ApplicationCredentialsSection";

// Application Credentials — list / create (one-time SecretReveal) / delete.
// User-scoped (getSession().user.id), DIRECT to Keystone via the proxy.
export default function SettingsApplicationCredentialsPage() {
  return <ApplicationCredentialsSection />;
}
