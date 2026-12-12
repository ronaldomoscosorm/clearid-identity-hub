import { createFileRoute } from "@tanstack/react-router";
import { VisitForm } from "@/components/VisitForm";

export const Route = createFileRoute("/_authenticated/visitas/nova")({
  head: () => ({ meta: [{ title: "Nova visita — Argus ClearID" }] }),
  component: () => <VisitForm />,
});
