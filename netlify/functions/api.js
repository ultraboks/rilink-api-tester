function json(statusCode, body) {
  return {
    statusCode,
    headers: {
      'content-type': 'application/json; charset=utf-8',
    },
    body: JSON.stringify(body),
  };
}

async function readRequestBody(event) {
  if (!event.body) {
    return {};
  }

  const text = event.isBase64Encoded
    ? Buffer.from(event.body, 'base64').toString('utf8')
    : event.body;

  return JSON.parse(text);
}

async function proxyUpstream(method, baseUrl, token, path, payload) {
  const targetUrl = `${baseUrl.replace(/\/+$/, '')}${path}`;
  const headers = { Accept: 'application/json' };

  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const init = {
    method,
    headers,
    signal: AbortSignal.timeout(30_000),
  };

  if (payload !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(payload);
  }

  const startedAt = Date.now();

  try {
    const upstream = await fetch(targetUrl, init);
    const rawText = await upstream.text();
    let body = rawText;

    try {
      body = JSON.parse(rawText);
    } catch {
      // Keep the raw response for troubleshooting non-JSON upstream errors.
    }

    const deliveryConfirmed = method === 'POST'
      && path === '/api/v1/messages/send'
      && upstream.ok
      && typeof body === 'object'
      && body?.success === true
      && typeof body?.message_id === 'string'
      && body.message_id.length > 0
      && body.interactive_fallback !== true;

    return json(200, {
      proxyOk: true,
      requestUrl: targetUrl,
      httpStatus: upstream.status,
      httpStatusText: upstream.statusText,
      durationMs: Date.now() - startedAt,
      body,
      isJson: typeof body === 'object',
      deliveryConfirmed,
    });
  } catch (error) {
    return json(200, {
      proxyOk: false,
      requestUrl: targetUrl,
      durationMs: Date.now() - startedAt,
      proxyError: `Could not reach Rilink API: ${error.message}`,
    });
  }
}

export async function handler(event) {
  if (event.httpMethod !== 'POST') {
    return json(405, { proxyError: 'Method not allowed.' });
  }

  let request;

  try {
    request = await readRequestBody(event);
  } catch {
    return json(400, { proxyError: 'Invalid JSON body sent to proxy.' });
  }

  const { baseUrl, token } = request;

  if (!baseUrl || typeof baseUrl !== 'string') {
    return json(400, { proxyError: 'baseUrl is required (e.g. https://rilink.id).' });
  }

  const route = event.path.endsWith('/devices')
    ? 'devices'
    : event.path.endsWith('/send')
      ? 'send'
      : '';

  if (route === 'devices') {
    return proxyUpstream('GET', baseUrl, token, '/api/v1/devices');
  }

  if (route === 'send') {
    if (!request.payload || typeof request.payload !== 'object') {
      return json(400, { proxyError: 'payload (object) is required.' });
    }

    return proxyUpstream(
      'POST',
      baseUrl,
      token,
      '/api/v1/messages/send',
      request.payload,
    );
  }

  return json(404, { proxyError: 'Unknown proxy route.' });
}
