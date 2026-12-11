// Netlify Function wrapper for the Express app (serverless-http 없이 직접 변환하는 최소 래퍼는 아님 -
// Netlify 배포 시 `npm i serverless-http` 후 아래 주석을 해제해 사용하세요.
// const serverless = require('serverless-http'); const app = require('../../server'); module.exports.handler = serverless(app);
module.exports.handler = async () => ({ statusCode: 501, body: 'Netlify 배포에는 serverless-http 설치가 필요합니다. README의 Netlify 절을 보세요.' });
