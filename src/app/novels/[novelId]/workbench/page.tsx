import { notFound, redirect } from 'next/navigation';
import { isValidUuid } from '@/lib/validation';

export default async function NovelWorkbench({
  params,
  searchParams,
}: {
  params: Promise<{ novelId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ novelId }, search] = await Promise.all([params, searchParams]);
  if (!isValidUuid(novelId)) notFound();
  const query = new URLSearchParams();
  for (const key of ['episode', 'filter', 'page', 'tab']) {
    const value = search[key];
    if (typeof value === 'string') query.set(key, value);
  }
  redirect(
    `/novels/${novelId}${query.size ? '?' + query : ''}${query.has('tab') ? '' : '#episodes'}`
  );
}
