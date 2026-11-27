# Despliegue de la app en el VPS (Ubuntu/Debian)

Guía paso a paso para subir el código al VPS y dejar el dashboard corriendo en
`https://esp32.tudominio.com` con TLS, como servicio systemd detrás de nginx.

> Reemplaza en todos los comandos:
> - `esp32.tudominio.com` → tu subdominio real
> - `<TU_REPO_GIT>` → la URL del repositorio (p. ej. `https://github.com/usuario/sp32.git`)
> - Ejecuta como un usuario con `sudo` (no como root directo, salvo que se indique).

Arquitectura del despliegue:

```
ESP32 (LAN) --HTTPS POST /api/ingest--> nginx :443 (TLS) --proxy--> Node :8080 (systemd) --> SQLite
                                         navegador --HTTPS--> dashboard (Basic Auth)
```

---

## 0. Requisitos previos

- VPS Ubuntu/Debian con acceso SSH y usuario con `sudo`.
- **DNS**: un registro **A** de `esp32.tudominio.com` apuntando a la IP pública del VPS.
  Verifícalo antes de pedir el certificado:

  ```bash
  dig +short esp32.tudominio.com      # debe devolver la IP del VPS
  ```

- Puertos 80 y 443 abiertos (ver paso 5, firewall).

---

## 1. Instalar dependencias del sistema

```bash
sudo apt update
sudo apt install -y git nginx curl

# Node.js 20 LTS desde NodeSource (el proyecto exige Node >= 18)
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt install -y nodejs

# Verifica
node -v        # v20.x
which node     # anota esta ruta: debe ser /usr/bin/node (la usa el .service)
```

> **Importante:** el archivo `esp32-monitor.service` arranca con `ExecStart=/usr/bin/node`.
> Si `which node` devuelve otra ruta (p. ej. instalaste con nvm), edita esa línea del
> `.service` en el paso 4 para que apunte a la ruta correcta. NodeSource sí instala en
> `/usr/bin/node`.

`better-sqlite3` trae binarios precompilados para Node 20; normalmente **no** necesitas
compilar. Si en el paso 3 fallara la instalación nativa, instala las herramientas de build:
`sudo apt install -y build-essential python3`.

---

## 2. Subir el código (git clone)

El servicio y nginx esperan el proyecto en `/opt/esp32-monitor` (la app queda en
`/opt/esp32-monitor/server`).

```bash
sudo mkdir -p /opt/esp32-monitor
sudo chown "$USER":"$USER" /opt/esp32-monitor
git clone <TU_REPO_GIT> /opt/esp32-monitor
```

Si tu repo tiene el `server/` en la raíz (como este proyecto), tras el clone debe existir
`/opt/esp32-monitor/server/package.json`. Compruébalo:

```bash
ls /opt/esp32-monitor/server/package.json    # debe existir
```

---

## 3. Instalar dependencias de Node y configurar secretos

```bash
cd /opt/esp32-monitor/server
npm ci --omit=dev          # instalación limpia solo de dependencias de producción
```

> Si el repo no incluye `package-lock.json`, usa `npm install --omit=dev`.

Crea el `.env` a partir del ejemplo y **cambia los secretos**:

```bash
cp .env.example .env

# Genera un token fuerte para el ESP32 y cópialo (lo necesitarás en el firmware):
openssl rand -hex 32
```

Edita `.env` (`nano .env`) y ajusta como mínimo:

```ini
PORT=8080
DEVICE_TOKEN=<pega-aqui-el-token-generado>   # == DEVICE_TOKEN del firmware
DASH_USER=admin
DASH_PASS=<una-clave-fuerte-para-el-dashboard>
OFFLINE_AFTER_MS=30000
RETENTION_DAYS=7
DB_PATH=/var/lib/esp32-monitor/data.db
```

Node aborta al arrancar si `DEVICE_TOKEN` o `DASH_PASS` están vacíos, así que no dejes los
valores de ejemplo.

---

## 4. Servicio systemd

El servicio corre como `www-data`. Deja el código a nombre de tu usuario SSH y guarda
SQLite fuera del checkout para que los despliegues no toquen los datos:

```bash
sudo install -d -o www-data -g www-data -m 750 /var/lib/esp32-monitor
sudo chown "$USER":www-data /opt/esp32-monitor/server/.env
sudo chmod 640 /opt/esp32-monitor/server/.env
```

Si ya usas `server/data.db`, detén el servicio antes de migrar SQLite. Mueve el archivo
`data.db` y, si existen, `data.db-wal` y `data.db-shm` a `/var/lib/esp32-monitor/`;
después cambia su dueño a `www-data`, configura `DB_PATH` y vuelve a iniciar el servicio:

```bash
sudo systemctl stop esp32-monitor.service
sudo mv /opt/esp32-monitor/server/data.db /var/lib/esp32-monitor/data.db
# Si existen, mueve también data.db-wal y data.db-shm antes de reiniciar.
sudo chown www-data:www-data /var/lib/esp32-monitor/data.db*
sudoedit /opt/esp32-monitor/server/.env  # añade DB_PATH=/var/lib/esp32-monitor/data.db
sudo systemctl start esp32-monitor.service
```

Comprueba que el usuario SSH pueda escribir en `/opt/esp32-monitor/server` para ejecutar
`npm ci` y que `www-data` pueda leer `.env`.

Instala la unidad:

```bash
cd /opt/esp32-monitor/server
sudo cp deploy/esp32-monitor.service /etc/systemd/system/

# Revisa que User=, WorkingDirectory= y ExecStart= (ruta de node) sean correctos:
sudoedit /etc/systemd/system/esp32-monitor.service

sudo systemctl daemon-reload
sudo systemctl enable --now esp32-monitor
sudo systemctl status esp32-monitor --no-pager
```

Deberías ver `active (running)`. Mira los logs si algo falla:

```bash
journalctl -u esp32-monitor -n 50 --no-pager
```

Prueba que Node responde localmente (aún sin nginx):

```bash
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8080/api/state
# 401 es correcto aquí: el endpoint pide Basic Auth. Significa que Node vive.
```

---

## 5. Firewall (si usas ufw)

```bash
sudo ufw allow OpenSSH
sudo ufw allow 'Nginx Full'     # abre 80 y 443
sudo ufw enable                 # si aún no estaba activo
sudo ufw status
```

---

## 6. nginx + TLS (Let's Encrypt)

```bash
cd /opt/esp32-monitor/server

# 1) Copia el vhost y pon tu dominio real en server_name
sudo cp deploy/nginx-esp32.conf /etc/nginx/sites-available/esp32
sudo sed -i 's/esp32\.tudominio\.com/TU_DOMINIO_REAL/g' /etc/nginx/sites-available/esp32
#   (reemplaza TU_DOMINIO_REAL arriba, o edítalo a mano:
#    sudoedit /etc/nginx/sites-available/esp32  -> cambia server_name)

# 2) Habilítalo
sudo ln -s /etc/nginx/sites-available/esp32 /etc/nginx/sites-enabled/
# (opcional) quita el sitio por defecto si estorba:
# sudo rm -f /etc/nginx/sites-enabled/default

# 3) Valida y recarga
sudo nginx -t && sudo systemctl reload nginx
```

En este punto `http://esp32.tudominio.com` ya debería pedir usuario/clave (Basic Auth).

Ahora emite el certificado. certbot reescribe el vhost para añadir el bloque `443` + la
redirección de 80→443:

```bash
sudo apt install -y certbot python3-certbot-nginx
sudo certbot --nginx -d esp32.tudominio.com
# elige redirigir HTTP a HTTPS cuando lo pregunte

# La renovación automática ya queda programada; puedes probarla en seco:
sudo certbot renew --dry-run
```

---

## 7. Verificación de extremo a extremo

```bash
# Dashboard por HTTPS (debe devolver 200 con credenciales correctas)
curl -s -o /dev/null -w "%{http_code}\n" -u admin:TU_CLAVE https://esp32.tudominio.com/api/state

# Simula una ingesta del ESP32 (debe devolver {"output":null} o el comando pendiente)
curl -s -X POST https://esp32.tudominio.com/api/ingest \
  -H "X-Device-Token: TU_DEVICE_TOKEN" -H "Content-Type: application/json" \
  -d '{"temp_c":25.3,"output":"off","rssi":-50,"ssid":"MiRed","ip":"192.168.1.50","uptime_ms":60000}'
```

Abre `https://esp32.tudominio.com` en el navegador → login con `DASH_USER`/`DASH_PASS` →
deberías ver el dashboard (aparecerá OFFLINE hasta que el ESP32 real empiece a reportar).

---

## 8. Configurar el firmware del ESP32

En `src/main.cpp`, antes de compilar y flashear, ajusta las constantes para que apunten al
VPS (ver `CLAUDE.md` → "Telemetría push"):

```cpp
#define VPS_INGEST_URL  "https://esp32.tudominio.com/api/ingest"
#define DEVICE_TOKEN    "el-mismo-token-del-.env-del-VPS"
// PUSH_INTERVAL_MS por defecto 10000 (10 s)
// VPS_TLS_INSECURE: 1 para bring-up rápido; 0 para validar contra VPS_ROOT_CA (ISRG Root X1)
```

El `DEVICE_TOKEN` del firmware **debe ser idéntico** al `DEVICE_TOKEN` del `.env` del VPS.
Luego compila y sube:

```bash
# desde tu máquina de desarrollo, en la raíz del proyecto
platformio run -t upload -e esp32doit-devkit-v1
platformio device monitor -b 115200     # verifica en el log que el POST devuelve 200
```

---

## 9. Despliegue automático al hacer push

El workflow `.github/workflows/deploy.yml` se ejecuta con cada push a `main` que cambie
`server/` o el propio workflow. También admite ejecución manual desde **Actions**.
Actualiza la app Node del VPS; el firmware ESP32 requiere flasheo físico u OTA aparte.

1. En el VPS, conserva el repositorio en `/opt/esp32-monitor` en la rama `main`, con
   `origin` apuntando a este repositorio. El usuario SSH debe ser dueño del checkout,
   poder ejecutar `git fetch` y `npm ci`, y tener Node/npm instalados. Si configuraste
   los permisos antiguos de esta guía (`server/` propiedad de `www-data`), devuélvelo
   al usuario SSH antes de activar el workflow:

   ```bash
   sudo chown -R "$USER":"$USER" /opt/esp32-monitor/server
   sudo chown "$USER":www-data /opt/esp32-monitor/server/.env
   sudo chmod 640 /opt/esp32-monitor/server/.env
   ```

   Configura `DB_PATH=/var/lib/esp32-monitor/data.db` y migra la base de datos como se
   indica en el paso 4. No uses `server/` como ubicación permanente de SQLite.
   Si el repositorio es privado, configura también en el VPS una clave de lectura para
   que `git fetch origin main` funcione sin interacción.

2. Crea una clave SSH dedicada en tu equipo y agrega su clave pública a
   `~/.ssh/authorized_keys` del usuario SSH del VPS:

   ```bash
   ssh-keygen -t ed25519 -f ./esp32_deploy_key -C esp32-deploy
   ```

3. Permite únicamente el reinicio del servicio sin contraseña a ese usuario con
   `sudo visudo -f /etc/sudoers.d/esp32-monitor-deploy`:

   ```text
   TU_USUARIO_SSH ALL=(root) NOPASSWD: /usr/bin/systemctl restart esp32-monitor.service
   ```

4. En **GitHub → Settings → Secrets and variables → Actions**, crea estos secretos:

   | Secreto | Valor |
   |---|---|
   | `VPS_SSH_HOST` | IP o nombre DNS del VPS |
   | `VPS_SSH_USER` | Usuario SSH que posee el checkout |
   | `VPS_SSH_KEY` | Contenido completo de `esp32_deploy_key` (clave privada) |
   | `VPS_SSH_KNOWN_HOSTS` | Línea de `known_hosts` para el VPS, ver abajo |

   Para obtener `VPS_SSH_KNOWN_HOSTS`, ejecuta en tu equipo
   `ssh-keyscan -H TU_HOST` (o `ssh-keyscan -p TU_PUERTO -H TU_HOST`) y **verifica la huella
   con una fuente confiable del VPS** antes de guardar la salida. Si SSH no usa el puerto
   22, crea además la variable de Actions `VPS_SSH_PORT` con el puerto.

5. Haz push a `main` con un cambio en `server/` y revisa la ejecución en **Actions**.
   El script remoto hace `git fetch`, avance rápido al commit del push, `npm ci`, reinicia
   `esp32-monitor` y comprueba que `/api/state` responde `401` sin credenciales. Si hay
   cambios locales en archivos versionados o la rama diverge, falla sin sobrescribirlos.

El archivo `.env`, la base de datos y sus archivos WAL permanecen únicamente en el VPS.
No añadas estas credenciales a GitHub ni al repositorio; solo la clave SSH de despliegue
va en los secretos de Actions. Si cambias `src/` o `include/` sin tocar `server/`, no se
despliega la app Node.

## 10. Actualizaciones manuales

```bash
cd /opt/esp32-monitor
git pull --ff-only origin main
npm --prefix server ci --omit=dev
sudo systemctl restart esp32-monitor.service
journalctl -u esp32-monitor -n 30 --no-pager
```

---

## Notas y resolución de problemas

- **SQLite / permisos:** si el servicio no puede abrir `data.db`, comprueba que `.env`
  tenga `DB_PATH=/var/lib/esp32-monitor/data.db` y que `www-data` sea dueño de esa carpeta.
  Nota: `esp32-monitor.service` trae `ProtectSystem=full` (deja `/usr`, `/boot`, `/etc` en
  solo lectura). `/opt` y `/var/lib` siguen siendo escribibles, así que ambas rutas de la
  base de datos funcionan.

- **502 Bad Gateway en nginx:** Node no está corriendo o escucha en otro puerto. Revisa
  `systemctl status esp32-monitor` y que `PORT` del `.env` coincida con el `proxy_pass` del
  vhost (`127.0.0.1:8080`).

- **El ESP32 no aparece / sigue OFFLINE:** verifica que `DEVICE_TOKEN` coincide en ambos
  lados, que `VPS_INGEST_URL` usa `https://` y la ruta `/api/ingest`, y mira los logs:
  `journalctl -u esp32-monitor -f`.

- **certbot falla:** casi siempre es DNS (el A no apunta aún al VPS) o el puerto 80 cerrado.
  Reconfirma `dig +short esp32.tudominio.com` y el firewall.

- **better-sqlite3 no instala:** instala `build-essential python3` y reintenta `npm ci`.
