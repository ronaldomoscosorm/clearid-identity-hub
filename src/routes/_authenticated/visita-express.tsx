import { createFileRoute } from "@tanstack/react-router";
import { VisitForm } from "@/components/VisitForm";

export const Route = createFileRoute("/_authenticated/visita-express")({
  head: () => ({ meta: [{ title: "Visita Express — Argus ClearID" }] }),
  component: () => <VisitForm express />,
});
