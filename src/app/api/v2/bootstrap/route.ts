import { getBootstrap } from '@/modules/v2/application/get-bootstrap';

export async function GET() {
  return Response.json(await getBootstrap(), { headers: { 'Cache-Control': 'no-store' } });
}
