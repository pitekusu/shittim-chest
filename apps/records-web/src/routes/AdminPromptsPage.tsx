import AdminPromptManager from "../components/AdminPromptManager";
import adminStyles from "../styles/admin.module.css";

export default function AdminPromptsPage({
  isAdmin,
  csrfToken,
}: {
  readonly isAdmin: boolean;
  readonly csrfToken: string;
}): React.JSX.Element {
  return (
    <div className={adminStyles.adminPage} data-route-motion-ready="">
      <AdminPromptManager canWrite={isAdmin} csrfToken={csrfToken} />
    </div>
  );
}
