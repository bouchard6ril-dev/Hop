
import { createClient } from "npm:@supabase/supabase-js@2.49.4";

Deno.serve(async (req: Request) => {

  const headers = {
    "Content-Type": "application/json"
  };

  const respond = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data, null, 2), {
      status,
      headers
    });

  if (req.method !== "POST") {
    return respond({ error: "Method not allowed" }, 405);
  }

  const url = Deno.env.get("SUPABASE_URL")!;
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

  // AUTHENTIFICATION SERVEUR

  const secretKeys = JSON.parse(
    Deno.env.get("SUPABASE_SECRET_KEYS") || "{}"
  );

  const providedKey = req.headers.get("apikey");

  const authorized =
    !!providedKey &&
    Object.values(secretKeys).some(
      secret => secret === providedKey
    );

  if (!authorized) {
    return respond({ error: "Unauthorized" }, 401);
  }

  const supabase = createClient(url, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false
    }
  });

  try {

    const body = await req.json().catch(() => ({}));

    // TEST DE SUPPRESSION PHYSIQUE

    if (body.mode === "test_delete") {

      const path = "_system_tests/" +
        crypto.randomUUID() + ".txt";

      const bucket = supabase.storage
        .from("hop-attachments");

      const { error: uploadError } = await bucket
        .upload(
          path,
          new Blob(["Hop ! — Test de suppression"], {
            type: "text/plain"
          }),
          { upsert: false }
        );

      if (uploadError) throw uploadError;

      const { error: deleteError } = await bucket
        .remove([path]);

      if (deleteError) throw deleteError;

      const { data: files, error: listError } =
        await bucket.list("_system_tests", {
          search: path.split("/").pop()
        });

      if (listError) throw listError;

      const exists = (files || []).some(
        file => file.name === path.split("/").pop()
      );

      return respond({
        mode: "test_delete",
        upload: "PASS",
        deletion: exists ? "FAIL" : "PASS",
        real_attachments_modified: 0
      });

    }

    // RECUPERATION DES DONNEES

    const { data: rows, error } = await supabase
      .from("hop_preferences")
      .select("owner_id, settings")
      .is("deleted_at", null);

    if (error) throw error;

    const report = {
      mode: body.mode === "purge"
        ? "purge"
        : "simulation",
      trash_count: 0,
      protected_count: 0,
      eligible_count: 0,
      deleted_count: 0
    };

    // ANALYSE DE LA CORBEILLE

    for (const row of rows || []) {

      const settings = row.settings || {};

      if (!Array.isArray(settings.hopTasks)) {
        continue;
      }

      const tasks = settings.hopTasks;

      const trash = Array.isArray(settings.hopTrash)
        ? settings.hopTrash
        : [];

      const activeIds = new Set(
        tasks.flatMap((task: any) =>
          (task.attachments || []).map(
            (attachment: any) => String(attachment.id)
          )
        )
      );

      report.trash_count += trash.length;

      // Le tri et la réservation SQL appliquent la même priorité.
      const ranked = trash.slice().sort((a: any, b: any) =>
        Number(b.removedAt || 0) - Number(a.removedAt || 0) ||
        String(b.attachment?.id || "").localeCompare(String(a.attachment?.id || ""))
      );

      for (const item of ranked.slice(5)) {
        const id = String(item.attachment?.id || "");
        const removedAt = Number(item.removedAt);
        if (!/^[A-Za-z0-9_-]+$/.test(id) ||
            !Number.isFinite(removedAt) || removedAt <= 0) {
          report.protected_count++;
          continue;
        }
        if (activeIds.has(id)) {
          report.protected_count++;
          continue;
        }
        report.eligible_count++;

        // PURGE REELLE

        if (body.mode === "purge") {

          // Reservation securisee du fichier

          const {
            data: reserved,
            error: reserveError
          } = await supabase.rpc(
            "hop_reserve_attachment",
            {
              p_owner: row.owner_id,
              p_attachment: id
            }
          );

          if (reserveError) throw reserveError;

          if (!reserved) {
            report.protected_count++;
            continue;
          }

          const path = row.owner_id + "/" + id;

          const bucket = supabase.storage
            .from("hop-attachments");

          // Suppression physique

          const { error: deleteError } =
            await bucket.remove([path]);

          if (deleteError) throw deleteError;

          // Verification de la suppression

          const {
            data: remaining,
            error: listError
          } = await bucket.list(row.owner_id, {
            search: id
          });

          if (listError) throw listError;

          if (
            (remaining || []).some(
              file => file.name === id
            )
          ) {
            throw new Error(
              "Attachment still present"
            );
          }

          // Mise a jour du registre de purge

          const { error: registryError } =
            await supabase
              .from("hop_attachment_purge")
              .update({
                purged_at: new Date().toISOString()
              })
              .eq("owner_id", row.owner_id)
              .eq("attachment_id", id);

          if (registryError) throw registryError;

          // Retrait du fichier de la corbeille

          const { error: finalizeError } =
            await supabase.rpc(
              "hop_finalize_attachment_purge",
              {
                p_owner: row.owner_id,
                p_attachment: id
              }
            );

          if (finalizeError) throw finalizeError;

          report.deleted_count++;

        }

      }

    }

    return respond(report);

  } catch (error) {

    console.error("Hop cleanup:", error);

    return respond({
      error: "Cleanup failed"
    }, 500);

  }

});

