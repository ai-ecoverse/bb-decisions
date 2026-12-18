import { toast } from "sonner";

/** Toast a failed or refused Decisions action; success shows through the refreshed list. */
export async function report(result: Promise<{ ok: boolean; reason?: string }>, failure: string) {
  try {
    const { ok, reason } = await result;
    if (!ok) toast.error(reason ? `${failure}: ${reason}` : failure);
  } catch (error) {
    toast.error(`${failure}: ${String(error)}`);
  }
}
