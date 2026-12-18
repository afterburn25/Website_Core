#!/usr/bin/env bash
# CI acceptance: install real keyless industry artifacts under their subfolder.
# without a rewrite router. This is NOT Apache/LiteSpeed or production proof.
set -euo pipefail

if [ "$#" -lt 1 ] || [ "$#" -gt 2 ] || [ ! -f "$1" ] || { [ "$#" -eq 2 ] && [ "$2" != '--browser' ] && [ "$2" != '--landscaping-browser' ] && [ "$2" != '--landscaping-switch-browser' ]; }; then
  echo 'Usage: bash tools/verify-subfolder-artifact.sh <industry-TEST-BUNDLE.zip> [--browser|--landscaping-browser|--landscaping-switch-browser]' >&2
  exit 2
fi

archive="$1"
workspace="$(mktemp -d /tmp/wc-subfolder-XXXXXX)"
# Fixed CI-only industry fixtures: never accept arbitrary database/site targets.
industry=catering
version=2.1.2
database=wc_subfolder_acceptance
site_name='Catering Subfolder CI'
table=wc_catering_inquiries
browser_mode=subfolder
if [ "${2:-}" = '--landscaping-browser' ] || [ "${2:-}" = '--landscaping-switch-browser' ]; then
  industry=landscaping
  version=1.0.1
  database=wc_landscaping_browser
  site_name='Landscaping Subfolder CI'
  table=wc_landscaping_estimates
  browser_mode=landscaping
fi
site="$workspace/www/$industry"
server_pid=""
cleanup() {
  if [ -n "$server_pid" ]; then
    kill "$server_pid" 2>/dev/null || true
    wait "$server_pid" 2>/dev/null || true
  fi
  if [ -s "$workspace/php.log" ]; then
    # The server log includes request URLs and status codes, not POST bodies.
    echo '--- Subfolder PHP server status log ---'
    tail -n 35 "$workspace/php.log"
  fi
  rm -rf "$workspace"
}
trap cleanup EXIT

mkdir -p "$site"
unzip -q "$archive" -d "$site"

test -f "$site/index.php"
test -f "$site/install.php"
test -f "$site/install/index.php"
test -f "$site/.htaccess"
test -f "$site/vendor/autoload.php"
test -z "$(find "$site" -type f -iname '*.zip' -print -quit)"
test ! -e "$site/config/config.php"
php -r '
  $m=json_decode(file_get_contents($argv[1]),true,512,JSON_THROW_ON_ERROR);
  if(($m["id"]??null)!=="cajunwebpro/".$argv[2]||($m["version"]??null)!==$argv[3]||isset($m["license_key"])){
    fwrite(STDERR,"Keyless package manifest missing or unexpected\n"); exit(1);
  }' "$site/modules/industries/industry-$industry/addon.json" "$industry" "$version"

# Native CI matrix runs MySQL 8.4 and MariaDB 11.4 separately.
php -r '
  $db=new PDO("mysql:host=127.0.0.1;port=3306","root","");
  $db->exec("CREATE DATABASE IF NOT EXISTS ".$argv[1]);' "$database"

# No dev-router.php and no web-server rewrite. Application URLs use
# index.php?p= or the index.php/PATH_INFO fallback.
php -S 127.0.0.1:8103 -t "$workspace/www" >"$workspace/php.log" 2>&1 &
server_pid="$!"
base="http://127.0.0.1:8103/$industry"

code=""
for i in $(seq 1 40); do
  code="$(curl -sS -o "$workspace/install.html" -w '%{http_code}' \
    -D "$workspace/install.headers" -b "$workspace/installer.cookies" \
    -c "$workspace/installer.cookies" -H 'X-Forwarded-Proto: https' \
    "$base/" 2>/dev/null || true)"
  if [ "$code" = '200' ] && grep -q 'Install' "$workspace/install.html"; then
    break
  fi
  sleep 1
done
test "$code" = '200'
grep -q "industry-$industry" "$workspace/install.html"

csrf="$(sed -n 's/.*name="installer_csrf" value="\([^"]*\)".*/\1/p' "$workspace/install.html" | head -1)"
cookie="$(sed -n 's/^[Ss]et-[Cc]ookie: WCINSTALL=\([^;]*\).*/\1/p' "$workspace/install.headers" | tail -1)"
if [ -z "$cookie" ]; then
  cookie="$(awk '$6=="WCINSTALL"{print $7}' "$workspace/installer.cookies" | tail -1)"
fi
test -n "$csrf"
test -n "$cookie"

status="$(curl -sS -o "$workspace/installed.html" -w '%{http_code}' \
  -H 'X-Forwarded-Proto: https' --cookie "WCINSTALL=$cookie" \
  -c "$workspace/installer.cookies" -X POST "$base/" \
  --data-urlencode "installer_csrf=$csrf" \
  --data-urlencode "site_name=$site_name" \
  --data-urlencode "base_url=https://127.0.0.1:8103/$industry" \
  --data-urlencode 'timezone=UTC' \
  --data-urlencode 'db_host=127.0.0.1' \
  --data-urlencode 'db_port=3306' \
  --data-urlencode "db_name=$database" \
  --data-urlencode 'db_user=root' \
  --data-urlencode 'db_pass=' \
  --data-urlencode 'db_prefix=wc_' \
  --data-urlencode 'owner_username=ci-subfolder' \
  --data-urlencode 'owner_email=subfolder@example.test' \
  --data-urlencode 'owner_password=ci-subfolder-test-only-1' \
  --data-urlencode 'owner_password2=ci-subfolder-test-only-1' \
  --data-urlencode "storage_path=$site/storage")"
if [ "$status" != '200' ] || ! grep -q 'Installation complete' "$workspace/installed.html"; then
  echo "Subfolder installer did not finish: HTTP $status" >&2
  # Do not echo the HTML response: it may preserve submitted form values.
  exit 1
fi

test -f "$site/config/config.php"
test -f "$site/config/installed.lock"
test ! -e "$site/install.php"
test ! -d "$site/install"

# Database must contain the enabled migrated package, not just its files.
php -r '
  $pdo=new PDO("mysql:host=127.0.0.1;port=3306;dbname=".$argv[1],"root","");
  $q=$pdo->prepare("SELECT version,state FROM wc_packages WHERE package_id=?");
  $q->execute(["cajunwebpro/".$argv[2]]);
  $package=$q->fetch(PDO::FETCH_ASSOC);
  if(($package["version"]??"")!==$argv[3]||($package["state"]??"")!=="enabled"){
    fwrite(STDERR,"Subfolder package not registered and enabled\n"); exit(1);
  }
  $q=$pdo->prepare("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=? AND table_name=?");
  $q->execute([$argv[1],$argv[4]]);
  if((int)$q->fetchColumn()!==1){
    fwrite(STDERR,"Subfolder industry migrations absent\n"); exit(1);
  }' "$database" "$industry" "$version" "$table"

test "$(curl -sS -o /dev/null -w '%{http_code}' "$base/index.php?p=/")" = '200'
test "$(curl -sS -o "$workspace/login-query.html" -w '%{http_code}' "$base/index.php?p=/admin/login")" = '200'
test "$(curl -sS -o "$workspace/login-pathinfo.html" -w '%{http_code}' "$base/index.php/admin/login")" = '200'
grep -Eq 'Sign in|Log in' "$workspace/login-query.html"
grep -q "/$industry/index.php?p=" "$workspace/login-query.html"
test "$(curl -sS -o /dev/null -w '%{http_code}' "$base/index.php?p=/unknown-subfolder-page")" = '404'
test "$(curl -sS -o /dev/null -w '%{http_code}' "$base/cron.php")" = '403'
test "$(curl -sS -o /dev/null -w '%{http_code}' "$base/install.php")" = '404'
test "$(curl -sS -o /dev/null -w '%{http_code}' "$base/assets/images/cajunwebpro-logo.png")" = '200'

# No credentials, license contents or private paths may appear in the report.
php tools/host-preflight.php "$site" > "$workspace/preflight.json"
php -r '
  $report=json_decode(file_get_contents($argv[1]),true,512,JSON_THROW_ON_ERROR);
  if(($report["core_version"]??null)!=="2.6.2"
    || ($report["installation_state"]??"")!=="marker_and_config_present"
    || ($report["industries"][0]["version"]??"")!==$argv[2]
    || ($report["checks"]["install_php_present"]??true)
    || ($report["checks"]["install_dir_present"]??true)) {
    fwrite(STDERR,"Subfolder installed-artifact preflight failed\n"); exit(1);
  }' "$workspace/preflight.json" "$version"

echo "Subfolder no-rewrite acceptance OK: real $industry $version ZIP, installer, database, URLs, assets, cleanup."

# Optional real browser gate. Retain exactly the installation above, swap the
# loopback listener for the TLS proxy on the configured public origin, and
# serve the same parent directory without a rewrite router on a second port.
if [ "${2:-}" = '--browser' ] || [ "${2:-}" = '--landscaping-browser' ] || [ "${2:-}" = '--landscaping-switch-browser' ]; then
  kill "$server_pid"
  wait "$server_pid" 2>/dev/null || true
  server_pid=""
  browser_args=()
  php_args=()
  if [ "${2:-}" = '--landscaping-switch-browser' ]; then
    php tools/prepare-industry-switch-fixture.php "$workspace"
    browser_args+=("$workspace/catering-unsigned.zip" "$workspace/catering-legacy-signed.zip" "$workspace/catering-signed.zip" "$workspace/catering-failure-signed.zip")
    php_args+=(-d upload_max_filesize=16M -d post_max_size=20M)
  fi
  # Model a host with reasonable package upload limits; the Core inspector
  # still applies its own archive checks. Only this isolated server is changed.
  php "${php_args[@]}" -S 127.0.0.1:8104 -t "$workspace/www" >>"$workspace/php.log" 2>&1 &
  server_pid="$!"
  openssl req -x509 -newkey rsa:2048 -nodes -days 1 \
    -subj /CN=127.0.0.1 -addext subjectAltName=IP:127.0.0.1 \
    -keyout "$workspace/key.pem" -out "$workspace/cert.pem" 2>/dev/null
  for i in $(seq 1 30); do
    if curl -fsS -o /dev/null "http://127.0.0.1:8104/$industry/index.php?p=/"; then break; fi
    sleep 1
  done
  node tools/verify-installed-browser.cjs "$workspace/key.pem" "$workspace/cert.pem" "$browser_mode" "${browser_args[@]}"
fi

if [ "$industry" = 'landscaping' ]; then
  # Independent DB proof: browser UI confirmation alone is insufficient.
  php -r '
    $p=new PDO("mysql:host=127.0.0.1;port=3306;dbname=wc_landscaping_browser","root","");
    $q=$p->prepare("SELECT status,service_interest,admin_notes,consent FROM wc_landscaping_estimates WHERE name=? AND email=?");
    foreach(["desktop","mobile"] as $viewport){
      $q->execute(["CI browser estimate ".$viewport,$viewport."@example.test"]);
      $rows=$q->fetchAll(PDO::FETCH_ASSOC);
      if(count($rows)!==1||$rows[0]["status"]!=="reviewing"
        ||$rows[0]["service_interest"]!=="Lawn Maintenance"
        ||$rows[0]["admin_notes"]!=="Reviewed in isolated browser acceptance: ".$viewport
        ||(int)$rows[0]["consent"]!==1){
        fwrite(STDERR,"Browser estimate database proof failed\n"); exit(1);
      }
    }
    echo "Landscaping browser estimate workflow persisted both fixture leads\n";'
fi

if [ "${2:-}" = '--landscaping-switch-browser' ]; then
  php -r '
    $db=new PDO("mysql:host=127.0.0.1;port=3306;dbname=wc_landscaping_browser","root","");
    $rows=$db->query("SELECT package_id,version,state FROM wc_packages WHERE package_id IN (\"cajunwebpro/landscaping\",\"cajunwebpro/catering\")")->fetchAll(PDO::FETCH_ASSOC);
    $byId=array_column($rows,null,"package_id");
    foreach(["cajunwebpro/landscaping"=>["1.0.1","enabled"],"cajunwebpro/catering"=>["2.1.2","disabled"]] as $id=>[$version,$state]){
      if(($byId[$id]["version"]??null)!==$version||($byId[$id]["state"]??null)!==$state){
        fwrite(STDERR,"Industry final state incorrect\n");exit(1);
      }
    }
    $q=$db->prepare("SELECT COUNT(*) FROM wc_catering_menu_categories WHERE name=? AND description=?");
    $q->execute(["CI browser switch category","Retain historical customer catalog across signed upgrades"]);
    if((int)$q->fetchColumn()!==1){
      fwrite(STDERR,"Catering category was lost/duplicated on switching\n");exit(1);
    }
    $q=$db->prepare("SELECT COUNT(*) FROM wc_package_journal WHERE package_id=? AND operation=? AND result=?");
    foreach([["stage","rejected",1],["stage","ok",3],["install","ok",1],["upgrade.start","ok",2],["upgrade","ok",1],["migrate","failed",1],["rollback","ok",1],["enable","ok",2],["disable","ok",2]] as [$op,$result,$minimum]){
      $q->execute(["cajunwebpro/catering",$op,$result]);
      if((int)$q->fetchColumn()<$minimum){
        fwrite(STDERR,"Industry switch lifecycle journal incomplete\n");exit(1);
      }
    }
    $q=$db->prepare("SELECT COUNT(*) FROM wc_migrations WHERE migration_id=?");
    $q->execute(["catering_9999_browser_rehearsal_failure"]);
    if((int)$q->fetchColumn()!==0){
      fwrite(STDERR,"Failed migration was incorrectly journaled as applied\n");exit(1);
    }
    echo "Industry switch/upgrade DB proof: strict rejection, final states, rollback journal and retained category\n";'
  # Compare all restored installed members with the signed successful update.
  # No path or customer data is printed.
  php -r '
    $zip = new ZipArchive();
    if ($zip->open($argv[1]) !== true) exit(1);
    $expected = $zip->getFromName("addon.json");
    $zip->close();
    $dir = $argv[2] . "/modules/industries/catering";
    $actual = file_get_contents($dir . "/addon.json");
    $manifest = json_decode($actual,true,512,JSON_THROW_ON_ERROR);
    if ($expected !== $actual || ($manifest["version"]??null)!=="2.1.2"
      || file_exists($dir . "/migrations/9999_browser_rehearsal_failure.php")
      || glob($dir . ".old-*")!==[]) {
      fwrite(STDERR,"Restored package manifest or rollback cleanup incorrect\n");exit(1);
    }
    $hashes=$manifest["integrity"]["files"]??[];
    if (!$hashes) exit(1);
    foreach ($hashes as $relative=>$hash) {
      if(!is_file($dir . "/" . $relative)||hash_file("sha256",$dir . "/" . $relative)!==$hash) {
        fwrite(STDERR,"Restored runtime member differs from signed upgrade\n");exit(1);
      }
    }
    echo "Restored package manifest and signed runtime file hashes verified\n";' "$workspace/catering-signed.zip" "$site"
  # Independently inspect the privately downloaded archive and the actual
  # safety snapshot; never publish these archives (they include fixture config).
  for viewport in desktop mobile; do
    python3 tools/verify-backup-offline.py "$workspace/downloaded-backup-$viewport.zip"
    python3 tools/verify-backup-offline.py "$workspace/safety-backup-$viewport.zip"
  done
  python3 - "$workspace" "$site" <<'PY'
import json
from pathlib import Path
import sys
from zipfile import ZipFile

workspace, site = map(Path, sys.argv[1:])
for viewport in ("desktop", "mobile"):
    name = f"ci-browser-restore-{viewport}.txt"
    original = f"CI synthetic upload before restore: {viewport}\n".encode()
    changed = f"CI synthetic upload after backup: {viewport}\n".encode()
    notes = f"Reviewed in isolated browser acceptance: {viewport}"
    changed_notes = f"Changed after browser backup: {viewport}"
    literal = lambda value: ("X'" + value.encode().hex() + "'").encode()
    for label, expected_file, expected_notes, absent_notes in (
        ("downloaded", original, notes, changed_notes),
        ("safety", changed, changed_notes, notes),
    ):
        with ZipFile(workspace / f"{label}-backup-{viewport}.zip") as archive:
            meta = json.loads(archive.read("meta.json"))
            assert {"wc_landscaping_estimates", "wc_catering_menu_categories"} <= set(meta["tables"]), "Industry tables missing from backup"
            assert archive.read(f"files/upload/{name}") == expected_file, "Unexpected archived upload"
            sql = archive.read("db.sql")
            lead_rows = [line for line in sql.splitlines()
                         if line.startswith(b"INSERT INTO `wc_landscaping_estimates` ")
                         and literal(f"CI browser estimate {viewport}") in line]
            assert len(lead_rows) == 1, "Expected one archived fixture lead"
            assert literal(expected_notes) in lead_rows[0] and literal(absent_notes) not in lead_rows[0], "Unexpected archived lead notes"
    assert (site / "upload" / name).read_bytes() == original, "Restored upload differs"
assert not (site / "storage" / "maintenance.flag").exists(), "Maintenance flag remains"
print("Recovery proof: independently verified downloaded and safety snapshots, archived lead notes and restored uploads")
PY
fi
