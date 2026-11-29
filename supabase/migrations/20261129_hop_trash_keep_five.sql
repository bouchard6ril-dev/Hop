-- La corbeille conserve les cinq pièces jointes supprimées les plus récentes.
-- Une réservation n'est autorisée que pour un fichier absent des Hop actifs
-- et classé au-delà de la cinquième position sous verrou du propriétaire.
CREATE OR REPLACE FUNCTION public.hop_reserve_attachment(
  p_owner uuid, p_attachment text
) RETURNS boolean
LANGUAGE plpgsql SET search_path TO ''
AS $function$
DECLARE
  v_settings jsonb;
BEGIN
  IF p_attachment IS NULL OR p_attachment !~ '^[A-Za-z0-9_-]+$' THEN
    RETURN false;
  END IF;

  SELECT settings INTO v_settings
  FROM public.hop_preferences
  WHERE owner_id = p_owner AND deleted_at IS NULL
  FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(
      COALESCE(v_settings->'hopTasks', '[]'::jsonb)
    ) AS t
    CROSS JOIN LATERAL jsonb_array_elements(
      COALESCE(t->'attachments', '[]'::jsonb)
    ) AS a
    WHERE a->>'id' = p_attachment
  ) THEN RETURN false; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM (
      SELECT item->'attachment'->>'id' AS id,
        CASE WHEN jsonb_typeof(item->'removedAt') = 'number'
          THEN (item->>'removedAt')::numeric ELSE 0 END AS removed_at,
        row_number() OVER (ORDER BY
          CASE WHEN jsonb_typeof(item->'removedAt') = 'number'
            THEN (item->>'removedAt')::numeric ELSE 0 END DESC,
          item->'attachment'->>'id' DESC
        ) AS position
      FROM jsonb_array_elements(
        COALESCE(v_settings->'hopTrash', '[]'::jsonb)
      ) AS item
    ) AS ranked
    WHERE ranked.id = p_attachment
      AND ranked.removed_at > 0 AND ranked.position > 5
  ) THEN RETURN false; END IF;

  INSERT INTO public.hop_attachment_purge(owner_id, attachment_id)
  VALUES (p_owner, p_attachment)
  ON CONFLICT DO NOTHING;
  RETURN true;
END;
$function$;
