import http from 'node:http';

http.createServer((request, response) => {
  const familyRoute = request.url.split('?')[0] === '/functions/v1/family-access';
  const upstream = http.request({
    hostname: '127.0.0.1', port: familyRoute ? 55125 : 55121,
    method: request.method, path: request.url, headers: request.headers,
  }, result => {
    response.writeHead(result.statusCode, result.headers);
    result.pipe(response);
  });
  upstream.on('error', () => {
    response.writeHead(502);
    response.end();
  });
  request.pipe(upstream);
}).listen(55120, '127.0.0.1');
