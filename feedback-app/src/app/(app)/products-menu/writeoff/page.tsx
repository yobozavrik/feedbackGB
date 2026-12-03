import { WriteoffForm } from "@/components/WriteoffForm";

export const dynamic = "force-dynamic";

/**
 * «Списання хлібу» — seller picks items from categories «Крафтовий хліб» (36)
 * and «Пиріжечки» (38), takes one mandatory photo, checks the act and
 * confirms. The server stores the photo, creates a Poster moving store storage
 * → «Списання ХЛІБА» (54) and posts the photo to the report group.
 * The header lives in the form: its back link changes per step.
 */
export default function WriteoffPage() {
  return (
    <main className="relative">
      <WriteoffForm />
    </main>
  );
}
