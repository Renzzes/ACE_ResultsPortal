import { AdminLayout } from "@/components/layout/admin-layout";
import { IdentityReviewContent } from "@/pages/staff/identity-review";

export default function AdminIdentityReviewPage() {
  return (
    <AdminLayout
      title="Identity Review"
      subtitle="ID documents from new registrations, and the photo taken each time a result is opened."
      fill
    >
      <IdentityReviewContent />
    </AdminLayout>
  );
}
