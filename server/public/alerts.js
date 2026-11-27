'use strict';

{
  const form = document.getElementById('alerts-form');
  const fields = document.getElementById('alerts-fields');
  const status = document.getElementById('alerts-status');
  const { email, lowEnabled, highEnabled, lowDraft, highDraft } = form.elements;

  async function request(options) {
    const response = await fetch('/api/alerts', options);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'No se pudo guardar la configuración.');
    return data;
  }

  function show(settings, saved = false) {
    email.value = settings.email ?? '';
    lowDraft.value = settings.lowC ?? settings.lowDraft ?? '';
    highDraft.value = settings.highC ?? settings.highDraft ?? '';
    lowEnabled.checked = settings.lowC !== null;
    highEnabled.checked = settings.highC !== null;
    status.textContent = [
      saved ? 'Configuración guardada.' : '',
      settings.mailConfigured ? '' : 'Falta configurar el remitente de Google en el servidor.',
    ].filter(Boolean).join(' ');
  }

  request().then((settings) => {
    show(settings);
    fields.disabled = false;
  }).catch(() => {
    status.textContent = 'No se pudieron cargar las alertas. Recarga la página para reintentar.';
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const low = lowDraft.value === '' ? null : lowDraft.valueAsNumber;
    const high = highDraft.value === '' ? null : highDraft.valueAsNumber;
    if ((lowEnabled.checked && low === null) || (highEnabled.checked && high === null)) {
      status.textContent = 'Ingresa un umbral para cada alarma que quieras activar.';
      return;
    }
    const settings = {
      email: email.value.trim() || null,
      lowC: lowEnabled.checked ? low : null,
      highC: highEnabled.checked ? high : null,
      lowDraft: low,
      highDraft: high,
    };
    fields.disabled = true;
    try {
      show(await request({
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(settings),
      }), true);
    } catch (error) {
      status.textContent = error.message;
    } finally {
      fields.disabled = false;
    }
  });
}
