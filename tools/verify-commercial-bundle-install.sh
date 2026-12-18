#!/usr/bin/env bash
# Native CI only: actual builder-produced commercial archives, disposable
# Ed25519 keys and controlled loopback license API. Never run on a live host.
set -euo pipefail
test "$#" -eq 0
umask 077
workspace="$(mktemp -d /tmp/wc-licensed-install-XXXXXX)"
site_pid=""
mock_pid=""
stop_site() {
  if [ -n "$site_pid" ]; then
    kill "$site_pid" 2>/dev/null || true
    wait "$site_pid" 2>/dev/null || true
    site_pid=""
  fi
}
cleanup() {
  stop_site
  if [ -n "$mock_pid" ]; then
    kill "$mock_pid" 2>/dev/null || true
    wait "$mock_pid" 2>/dev/null || true
  fi
  # Do not publish any config, cookies, license payloads, keys, or logs.
  rm -rf "$workspace"
}
trap cleanup EXIT
export NO_PROXY=127.0.0.1,localhost
export no_proxy="$NO_PROXY"
api=http://127.0.0.1:18118/api
base=http://127.0.0.1:18119
php -r '
  $kp=sodium_crypto_sign_keypair();
  file_put_contents($argv[1]."/secret",base64_encode(sodium_crypto_sign_secretkey($kp)));
  file_put_contents($argv[1]."/public",base64_encode(sodium_crypto_sign_publickey($kp)));
  $wrong=sodium_crypto_sign_keypair();
  file_put_contents($argv[1]."/wrong-public",base64_encode(sodium_crypto_sign_publickey($wrong)));
' "$workspace"
E2E_LOG="$workspace/mock.jsonl" php -S 127.0.0.1:18118 -t tests/fixtures/license-api \
  >"$workspace/mock.log" 2>&1 &
mock_pid=$!
for i in $(seq 1 30); do
  if curl --noproxy '*' -sS --max-time 2 -o /dev/null http://127.0.0.1:18118/ 2>/dev/null; then break; fi
  sleep 1
done
kill -0 "$mock_pid"

# Creates only named disposable CI database schemas on the isolated service.
prepare_database() {
  php -r '
    $p=new PDO("mysql:host=127.0.0.1;port=3306","root","");
    if(!in_array($argv[1],["wc_lic_bundle_catering","wc_lic_bundle_landscaping"],true)) exit(1);
    $p->exec("CREATE DATABASE IF NOT EXISTS ".$argv[1]);
    $q=$p->prepare("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=?");
    $q->execute([$argv[1]]);
    if((int)$q->fetchColumn()!==0){fwrite(STDERR,"Fixture database must be empty\n");exit(1);}
  ' "$database"
}
assert_no_install() {
  test ! -e "$site/config/config.php"
  test ! -e "$site/config/installed.lock"
  test -f "$site/install.php"
  test -d "$site/install"
  prepare_database
}
start_site() {
  local keyfile="$1"
  WC_INSTALL_TRUST_PUBLIC_KEYS="$(cat "$keyfile")" WC_LICENSE_API_URL="$api" \
    php -S 127.0.0.1:18119 -t "$site" >"$workspace/site.log" 2>&1 &
  site_pid=$!
  for i in $(seq 1 40); do
    if curl --noproxy '*' -sS --max-time 2 -o /dev/null "$base/assets/images/cajunwebpro-logo.png" 2>/dev/null; then break; fi
    sleep 0.25
  done
  kill -0 "$site_pid"
}
# Use the same real setup claim and CSRF flow as the production installer.
submit_install() {
  local domain="$1"
  local status csrf cookie
  local -a claim_args=()
  if [ -n "$claim_cookie" ]; then claim_args+=(--cookie "WCINSTALL=$claim_cookie"); fi
  status="$(curl --noproxy '*' -sS --max-time 30 -o "$workspace/get.html" -w '%{http_code}' \
    -D "$workspace/get.headers" "${claim_args[@]}" -c "$workspace/cookies" \
    -H 'X-Forwarded-Proto: https' "$base/")"
  test "$status" = 200
  grep -q "industry-$industry" "$workspace/get.html"
  csrf="$(sed -n 's/.*name="installer_csrf" value="\([^"]*\)".*/\1/p' "$workspace/get.html" | head -1)"
  cookie="$(sed -n 's/^[Ss]et-[Cc]ookie: WCINSTALL=\([^;]*\).*/\1/p' "$workspace/get.headers" | tail -1)"
  if [ -z "$cookie" ]; then
    cookie="$(awk '$6=="WCINSTALL"{print $7}' "$workspace/cookies" | tail -1)"
  fi
  cookie="${cookie:-$claim_cookie}"
  test -n "$csrf"
  test -n "$cookie"
  claim_cookie="$cookie"
  status="$(curl --noproxy '*' -sS --max-time 60 -o "$workspace/post.html" -w '%{http_code}' \
    -H 'X-Forwarded-Proto: https' --cookie "WCINSTALL=$cookie" -c "$workspace/cookies" \
    -X POST "$base/" \
    --data-urlencode "installer_csrf=$csrf" \
    --data-urlencode 'site_name=Commercial Bundle CI' \
    --data-urlencode "base_url=https://$domain" \
    --data-urlencode 'timezone=UTC' \
    --data-urlencode 'db_host=127.0.0.1' \
    --data-urlencode 'db_port=3306' \
    --data-urlencode "db_name=$database" \
    --data-urlencode 'db_user=root' \
    --data-urlencode 'db_pass=' \
    --data-urlencode 'db_prefix=wc_' \
    --data-urlencode 'owner_username=ci-license-bundle' \
    --data-urlencode 'owner_email=license-bundle@example.test' \
    --data-urlencode 'owner_password=ci-only-bundle-pass-1' \
    --data-urlencode 'owner_password2=ci-only-bundle-pass-1' \
    --data-urlencode "storage_path=$site/storage")"
  test "$status" = 200
}
# Never accept a remote, existing, or user-supplied installation target.
for industry in catering landscaping; do
  case "$industry" in
    catering) version=2.1.2; table=wc_catering_inquiries; title=Catering ;;
    landscaping) version=1.0.1; table=wc_landscaping_estimates; title=Landscaping ;;
  esac
  database="wc_lic_bundle_$industry"
  license="GOOD-CI-COMMERCIAL-$industry"
  printf '%s\n' "$license" >"$workspace/license"
  echo "Building $industry licensed archive from authoritative snapshot"
  if [ -d "$workspace/prod-vendor/vendor" ]; then
    WC_BUILD_VENDOR_DIR="$workspace/prod-vendor/vendor" WC_BUNDLE_SIGN_KEY="$(cat "$workspace/secret")" \
      php tools/build-packages.php bundle "$industry" "$license" "$workspace/dist"
  else
    WC_BUNDLE_SIGN_KEY="$(cat "$workspace/secret")" \
      php tools/build-packages.php bundle "$industry" "$license" "$workspace/dist"
  fi
  archive="$workspace/dist/Website-Core-$industry-2.6.2-BUNDLE.zip"
  digest="$(sha256sum "$archive" | cut -d' ' -f1)"
  php tools/verify-signed-bundle-offline.php "$archive" "$workspace/public" "$workspace/license" \
    --industry "$industry" --core-version 2.6.2 --module-version "$version" --expected-sha256 "$digest"
  if [ ! -d "$workspace/prod-vendor/vendor" ]; then
    mkdir "$workspace/prod-vendor"
    unzip -q "$archive" 'vendor/*' -d "$workspace/prod-vendor"
  fi
  site="$workspace/$industry"
  mkdir "$site"
  unzip -q "$archive" -d "$site"
  prepare_database
  rm -f "$workspace/cookies" "$workspace/mock.jsonl"
  claim_cookie=""
  echo "Checking wrong independent signer before license transmission"
  start_site "$workspace/wrong-public"
  submit_install e2e.example.com
  grep -q 'Licensed bundle signature is missing, untrusted or invalid.' "$workspace/post.html"
  if grep -q 'Installation complete' "$workspace/post.html"; then
    echo 'Refused installer request incorrectly completed' >&2; exit 1
  fi
  test ! -s "$workspace/mock.jsonl"
  assert_no_install
  stop_site

  echo "Checking explicit domain denial without schema or owner creation"
  start_site "$workspace/public"
  submit_install unregistered.example.com
  grep -q 'Domain not registered' "$workspace/post.html"
  if grep -q 'Installation complete' "$workspace/post.html"; then
    echo 'Refused installer request incorrectly completed' >&2; exit 1
  fi
  assert_no_install

  echo "Installing actual independently verified commercial archive"
  submit_install e2e.example.com
  grep -q 'Installation complete' "$workspace/post.html"
  test -f "$site/config/config.php"
  test -f "$site/config/installed.lock"
  test ! -e "$site/install.php"
  test ! -d "$site/install"
  php -r '
    $p=new PDO("mysql:host=127.0.0.1;port=3306;dbname=".$argv[1],"root","");
    $rows=$p->query("SELECT license_key,license_domain,license_valid,license_deactivated,license_validated_at FROM wc_license")->fetchAll(PDO::FETCH_ASSOC);
    if(count($rows)!==1||$rows[0]["license_key"]!==$argv[2]||$rows[0]["license_domain"]!=="e2e.example.com"||
      (int)$rows[0]["license_valid"]!==1||(int)$rows[0]["license_deactivated"]!==0||empty($rows[0]["license_validated_at"])) exit(1);
    $q=$p->prepare("SELECT version,state FROM wc_packages WHERE package_id=?");
    $q->execute(["cajunwebpro/".$argv[3]]);
    $package=$q->fetch(PDO::FETCH_ASSOC);
    if(($package["version"]??null)!==$argv[4]||($package["state"]??null)!=="enabled")exit(1);
    $q=$p->prepare("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=? AND table_name=?");
    $q->execute([$argv[1],$argv[5]]);
    if((int)$q->fetchColumn()!==1)exit(1);
    $q=$p->prepare("SELECT COUNT(*) FROM wc_admins WHERE username=? AND role=?");
    $q->execute(["ci-license-bundle","owner"]);
    if((int)$q->fetchColumn()!==1)exit(1);
    $config=require $argv[6]."/config/config.php";
    if(($config["trust"]["public_keys"]??null)!==[trim(file_get_contents($argv[7]))]||
      ($config["trust"]["allow_unsigned"]??true)!==false||
      ($config["license"]["api_url"]??null)!==$argv[8])exit(1);
    echo "Installed license, owner, strict trust, package and native schema verified\n";
  ' "$database" "$license" "$industry" "$version" "$table" "$site" "$workspace/public" "$api"

  # Assert the installer forwarded only the known synthetic key and domains,
  # and never forwarded the wrong-signer request.
  python3 - "$workspace/mock.jsonl" "$license" <<'PY'
import json, sys
with open(sys.argv[1], encoding="utf-8") as log:
    requests = [json.loads(line) for line in log if line.strip()]
assert len(requests) == 2, "Expected exactly two trusted installer validation requests"
assert all(r["license_key"] == sys.argv[2] for r in requests), "Unexpected license request"
assert [r["domain"] for r in requests] == ["unregistered.example.com", "e2e.example.com"], "Unexpected validation domains"
PY
  code="$(curl --noproxy '*' -sS --max-time 30 -o "$workspace/home.html" -w '%{http_code}' "$base/index.php")"
  test "$code" = 200
  grep -q "$title" "$workspace/home.html"
  if grep -q 'License Warning' "$workspace/home.html"; then
    echo 'Authorized installation displays license warning' >&2; exit 1
  fi
  stop_site
  echo "PASS: $industry exact commercial archive, wrong signer, domain denial, authorized native install"
done
