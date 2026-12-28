import { createClient } from "npm:@supabase/supabase-js@2.49.4";

const origin = "https://bouchard6ril-dev.github.io";
const redirectTo = origin + "/Hop/invite.html";
// Enable only after custom SMTP delivery has been configured and verified.
const emailEnabled = Deno.env.get("HOP_INVITE_EMAIL_ENABLED") === "true";
const cors = {
  "Access-Control-Allow-Origin": origin,
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
};
const reply = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" },
});
const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false, autoRefreshToken: false },
});

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (request.method !== "POST" || request.headers.get("origin") !== origin) return reply({ error: "forbidden" }, 403);
  const bearer = request.headers.get("authorization")?.match(/^Bearer (.+)$/i)?.[1];
  if (!bearer) return reply({ error: "unauthorized" }, 401);
  try {
    const { data: identity, error: identityError } = await admin.auth.getUser(bearer);
    if (identityError || !identity.user) return reply({ error: "unauthorized" }, 401);
    const { data: allowed, error: allowedError } = await admin.from("hop_invite_admins")
      .select("owner_id").eq("owner_id", identity.user.id).maybeSingle();
    if (allowedError) throw allowedError;
    if (!allowed) return reply({ error: "forbidden" }, 403);
    const body = await request.json();
    if (body?.action === "status") return reply({ can_invite: true, email_enabled: emailEnabled });
    if (body?.action !== "invite") return reply({ error: "invalid_action" }, 400);
    const email = String(body.email || "").trim().toLowerCase();
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email === identity.user.email?.toLowerCase()) {
      return reply({ error: "invalid_email" }, 400);
    }
    const grantCatalog = async (memberId: string) => {
      const { error } = await admin.from("hop_catalog_members").upsert({
        owner_id: identity.user.id, member_id: memberId,
      }, { onConflict: "owner_id,member_id" });
      if (error) throw error;
    };
    if (emailEnabled) {
      const { data: invited, error } = await admin.auth.admin.inviteUserByEmail(email, { redirectTo });
      if (error) {
        console.error("Hop email invitation failed:", error.code || error.message);
        return reply({ error: "email_delivery_failed" }, 502);
      }
      if (!invited?.user?.id) throw Error("invite_user_missing");
      await grantCatalog(invited.user.id);
      return reply({ sent: true });
    }
    let linkType: "invite" | "recovery" = "invite";
    let { data, error } = await admin.auth.admin.generateLink({ type: "invite", email, options: { redirectTo } });
    if (error?.code === "email_exists") {
      // The first invite is consumed on verification, even when password setup did not finish.
      // Only offer account activation again for an account that was originally invited.
      let invited = false;
      for (let page = 1; page <= 100; page++) {
        const { data: users, error: listError } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
        if (listError) throw listError;
        const existing = users.users.find(user => user.email?.toLowerCase() === email);
        if (existing) { invited = !!existing.invited_at; break; }
        if (users.users.length < 1000) break;
      }
      if (!invited) return reply({ error: "existing_account" }, 409);
      linkType = "recovery";
      ({ data, error } = await admin.auth.admin.generateLink({ type: "recovery", email, options: { redirectTo } }));
    }
    if (error) {
      console.error("Hop invitation failed:", error.code || error.message);
      return reply({ error: "invite_failed" }, 400);
    }
    if (!data?.user?.id) throw Error("invite_user_missing");
    await grantCatalog(data.user.id);
    const tokenHash = data?.properties?.hashed_token;
    if (!tokenHash) throw Error("invite_token_missing");
    // A fragment stays out of HTTP requests. The invitee explicitly verifies it on invite.html.
    const link = redirectTo + "#token_hash=" + encodeURIComponent(tokenHash) + "&type=" + linkType;
    return reply({ link, renewed: linkType === "recovery" });
  } catch (error) {
    console.error("Hop invitation error:", error);
    return reply({ error: "server_error" }, 500);
  }
});
