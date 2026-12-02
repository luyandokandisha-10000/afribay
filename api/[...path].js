import { requestHandler } from '../server/app.js';

export const config = {
  api: {
    bodyParser: false
  }
};

export default async function handler(req, res) {
  return requestHandler(req, res);
}
