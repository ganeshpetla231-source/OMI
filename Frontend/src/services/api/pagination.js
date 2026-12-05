export function normalizePagination(pagination, fallback = {}) {
  const page = Number(pagination?.page ?? fallback.page) || 1;
  const limit = Number(pagination?.limit ?? fallback.limit) || 0;
  const total = Number(pagination?.total ?? fallback.total) || 0;
  const pages = Number(pagination?.totalPages ?? pagination?.pages ?? fallback.pages)
    || (limit ? Math.ceil(total / limit) : 0);

  return {
    ...fallback,
    ...pagination,
    page,
    limit,
    total,
    pages,
  };
}
