import { createFileRoute } from "@tanstack/react-router";
import { VisitEditForm } from "@/components/VisitForm";

export const Route = createFileRoute("/_authenticated/visitas/$id")({
  head: () => ({ meta: [{ title: "Editar visita — Argus ClearID" }] }),
  component: EditarVisitaPage,
});

function EditarVisitaPage() {
  const { id } = Route.useParams();
  return <VisitEditForm visitEventId={id} />;
}
