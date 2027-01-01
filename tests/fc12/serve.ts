// Constrain the unchanged Edge Function to this test's loopback listener.
const [filename, port] = Deno.args;
const serve = Deno.serve;
Object.defineProperty(Deno, 'serve', {
  value: (handler: Deno.ServeHandler) =>
    serve({ hostname: '127.0.0.1', port: Number(port) }, handler),
});
if (Deno.env.get('FC12_SYNTHETIC_GOOGLE') === 'true') {
  const fetchFromNetwork = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    if (String(input) === 'https://oauth2.googleapis.com/token') {
      const body = new URLSearchParams(String(init?.body));
      if (body.get('grant_type') === 'authorization_code' && body.get('code') === 'synthetic-google-code') {
        return Response.json({ refresh_token: 'synthetic-replacement-grant' });
      }
      return Response.json({ error: 'invalid_grant' }, { status: 400 });
    }
    return fetchFromNetwork(input, init);
  };
}
await import(new URL(filename, import.meta.url).href);
