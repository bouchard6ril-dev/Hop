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
    if (emailEnabled) {
      const { error } = await admin.auth.admin.inviteUserByEmail(email, { redirectTo });
      if (error) {
        console.error("Hop email invitation failed:", error.code || error.message);
        return reply({ error: "email_delivery_failed" }, 502);
      }
      return reply({ sent: true });
    }
    const { data, error } = await admin.auth.admin.generateLink({ type: "invite", email, options: { redirectTo } });
    if (error) {
      // Avoid disclosing whether an address already has an account.
      console.error("Hop invitation failed:", error.code || error.message);
      return reply({ error: "invite_failed" }, 400);
    }
    if (!data?.properties?.action_link) throw Error("invite_link_missing");
    return reply({ link: data.properties.action_link });
  } catch (error) {
    console.error("Hop invitation error:", error);
    return reply({ error: "server_error" }, 500);
  }
});
