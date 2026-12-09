export function uploadPdf(form, onProgress) {
  return new Promise((resolve, reject) => {
    const request = new globalThis.XMLHttpRequest();
    request.withCredentials = true;
    request.open('POST', '/api/documents/upload');
    request.upload.addEventListener('progress', (event) => {
      if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100));
    });
    request.addEventListener('load', () => {
      let data;
      try {
        data = JSON.parse(request.responseText);
      } catch {
        reject(new Error(`The local server returned an invalid response (${request.status}).`));
        return;
      }
      if (request.status < 200 || request.status >= 300) {
        reject(new Error(data.error?.message || `Upload failed (${request.status}).`));
        return;
      }
      resolve(data);
    });
    request.addEventListener('error', () => reject(new Error('Could not reach the local server while uploading the PDF. Check that OMI is running and try again.')));
    request.addEventListener('abort', () => reject(new Error('PDF upload was cancelled.')));
    request.send(form);
  });
}
