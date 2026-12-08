# Backend follow-up for frontend integration

No backend files were changed in this frontend fix.

- Add the frontend's exact browser origin to `CLIENT_URLS` on the backend laptop. For example, include `http://localhost:5173` or the frontend laptop's LAN origin. Without the origin, browser requests can fail CORS even when `/api/health` is reachable from a command line.
- Seed communication questions with the practice skills/tags (`practice:intro`, `practice:star`, `practice:filler`, `practice:pace`). The frontend now creates contract-compliant five-question communication interviews and sends the selected skill, but the current API has no `preferredQuestionId` field, so it cannot guarantee that the exact card prompt appears in the interview.
- Add a paginated admin question-list endpoint that supports inactive questions and admin filters. The current public `GET /questions` contract returns active questions only, so the admin inactive filter/export cannot retrieve archived questions.
- Consider adding `category` to report summaries (or supported category/date query filters). The report list contract omits category; the frontend currently infers it from the generated report title to preserve the existing category filter.
- The admin dashboard contract reports question counts only, not user/interview totals, and the analytics contract omits practice hours, best score, and technical/communication skill breakdowns. The frontend now shows those unavailable metrics as `—` rather than reporting false zeroes.
