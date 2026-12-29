-- SQL 17: stok di lokasi transit (TRANSIT, TRANSIT OFFLINE, ...) bisa dipick. Jalankan setelah 16. Aman dijalankan ulang.
-- TRANSIT-UR (barang Urban) dan lokasi karantina/damage/expired/staging/buffer/urban/Zone 1 tetap ditahan.
-- Aturan yang sama ada di src/utils/calculations.ts (isStockPickable); ubah keduanya bersamaan.
create or replace function wms_private.stock_pickable(p jsonb)
 returns boolean
 language plpgsql
 stable
 set search_path to ''
as $function$
declare ed text=lower(trim(coalesce(p->>'expiredDate',''))); d date;parts text[];
begin
 if lower(coalesce(p->>'status',''))~'(damage|rusak|expired|kedaluwarsa|hold|karantina|quarantine)' or lower(coalesce(p->>'location',''))~'(karantina|quarantine|hold|damage|rusak|expired|staging|buffer|urban|transit[-_ ]*ur([^a-z]|$))' or regexp_replace(upper(coalesce(p->>'location','')),'[-_[:space:]]','','g') like '%ZONE1%' then return false;end if;
 if ed in ('','-','--','no expired','no ed','no_expired','noed') then return true;end if;
 if ed~'^\d{1,2}/\d{1,2}/\d{4}$' then parts=string_to_array(ed,'/');d=make_date(parts[3]::int,parts[2]::int,parts[1]::int);
 elsif ed~'^\d{4}-\d{2}-\d{2}$' then d=ed::date;else return false;end if;
 return d>(now() at time zone 'Asia/Jakarta')::date;
 exception when others then return false;
end;$function$;
revoke all on function wms_private.stock_pickable(jsonb) from public, anon, authenticated;
