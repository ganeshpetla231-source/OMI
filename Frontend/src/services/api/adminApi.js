import { apiClient } from './client';
import { cacheQuestions, removeCachedQuestion } from '../offline/localQuestions';
import { mockAdminApi } from '../mock/adminApi';

function normalizeQuestion(response) {
  const question = response.data?.question || response.data?.item || response.data;
  if (!question || typeof question !== 'object') {
    throw new Error('The server returned an invalid question.');
  }
  return question;
}

export const realAdminApi = {
  async getDashboard() {
    const response = await apiClient.get('/admin/dashboard');
    return response.data?.dashboard || response.data;
  },
  async createQuestion(payload) {
    const response = await apiClient.post('/admin/questions', payload);
    const question = normalizeQuestion(response);
    await cacheQuestions([question]);
    return { question };
  },
  async updateQuestion(id, payload) {
    const response = await apiClient.put(`/admin/questions/${encodeURIComponent(id)}`, payload);
    const question = normalizeQuestion(response);
    await cacheQuestions([question]);
    return { question };
  },
  async deleteQuestion(id) {
    await apiClient.delete(`/admin/questions/${encodeURIComponent(id)}`);
    await removeCachedQuestion(id);
    return { id };
  },
};

function selectedApi() {
  return import.meta.env.VITE_USE_MOCK === 'true' ? mockAdminApi : realAdminApi;
}

export const adminApi = {
  getDashboard: (...args) => selectedApi().getDashboard(...args),
  createQuestion: (...args) => selectedApi().createQuestion(...args),
  updateQuestion: (...args) => selectedApi().updateQuestion(...args),
  deleteQuestion: (...args) => selectedApi().deleteQuestion(...args),
};
