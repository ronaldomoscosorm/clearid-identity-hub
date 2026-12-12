import { createFileRoute } from "@tanstack/react-router";
import { VisitEditForm } from "@/components/VisitForm";

export const Route = createFileRoute("/_authenticated/visita-express/$id")({
  head: () => ({ meta: [{ title: "Editar visita — Argus ClearID" }] }),
  component: EditarVisitaExpressPage,
});

function EditarVisitaExpressPage() {
  const { id } = Route.useParams();
  return <VisitEditForm express visitEventId={id} />;
}
