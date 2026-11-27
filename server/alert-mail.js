'use strict';

const nodemailer = require('nodemailer');

function startAlertMail(db, { from, transport }) {
  let sending = false;

  async function drain() {
    if (sending) return;
    sending = true;
    try {
      let event;
      while ((event = db.nextAlert())) {
        try {
          await transport.sendMail({
            from,
            to: event.email,
            subject: `ESP32 Monitor · Alarma ${event.kind} de temperatura`,
            text: [
              `Alarma ${event.kind} de temperatura`,
              `Temperatura: ${event.temp_c} °C`,
              `Umbral: ${event.threshold} °C`,
              `Fecha y hora de recepción (UTC): ${new Date(event.ts).toISOString()}`,
            ].join('\n'),
          });
        } catch (error) {
          if (event.attempts >= 3) {
            console.error('Fallo definitivo del correo de alerta', event.id, error.code);
            db.removeAlert(event.id);
          } else {
            db.retryAlert(event.id, Date.now() + 60_000 * 2 ** event.attempts);
          }
          continue;
        }
        db.removeAlert(event.id);
      }
    } catch (error) {
      console.error('Error al procesar la cola de alertas', error.code);
    } finally {
      sending = false;
    }
  }

  drain();
  const timer = setInterval(drain, 5_000);
  timer.unref();
  return () => clearInterval(timer);
}

function configureGmail(db, env) {
  const from = env.SMTP_USER?.trim();
  const pass = env.SMTP_APP_PASSWORD?.replace(/\s/g, '');
  if (!from || !pass) return false;

  startAlertMail(db, {
    from,
    transport: nodemailer.createTransport({
      host: 'smtp.gmail.com',
      port: 587,
      secure: false,
      requireTLS: true,
      auth: { user: from, pass },
      connectionTimeout: 15_000,
      greetingTimeout: 15_000,
      socketTimeout: 30_000,
    }),
  });
  return true;
}

module.exports = { configureGmail, startAlertMail };
