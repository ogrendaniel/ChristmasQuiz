import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import QuestionManager from './QuestionManager';
import { fetchAuthAPI } from '../config';

jest.mock('../config', () => ({ API_URL: '', fetchAuthAPI: jest.fn(), fetchAPI: jest.fn() }));

test('previews device files and sends them with the saved question', async () => {
  const reply = data => ({ ok: true, json: async () => data });
  fetchAuthAPI.mockImplementation(async url => {
    if (url === '/api/question-sets') return reply({ question_sets: [{ id: 'my-set', name: 'My quiz' }] });
    if (url === '/api/images') return reply({ images: [] });
    return reply({ questions: [] });
  });
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  const originalShow = HTMLDialogElement.prototype.showModal;
  const originalClose = HTMLDialogElement.prototype.close;
  URL.createObjectURL = jest.fn(file => 'blob:' + file.name);
  URL.revokeObjectURL = jest.fn();
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open');
    this.dispatchEvent(new Event('close'));
  };
  const image = new File(['picture'], 'tree.png', { type: 'image/png' });
  const clip = new File(['clip'], 'intro.mp4', { type: 'video/mp4' });

  try {
    render(<QuestionManager onBack={jest.fn()} />);
    const add = await screen.findByRole('button', { name: 'Add question' });
    await waitFor(() => expect(add).toBeEnabled());
    fireEvent.click(add);
    fireEvent.change(screen.getByLabelText('Question', { exact: true }), { target: { value: 'What is this?' } });
    fireEvent.change(screen.getByLabelText('Correct answer'), { target: { value: 'A tree' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add picture' }));
    fireEvent.change(screen.getByLabelText('Browse for picture 1'), { target: { files: [image] } });
    fireEvent.change(screen.getByLabelText('Browse for video'), { target: { files: [clip] } });

    fireEvent.click(screen.getByRole('button', { name: 'Preview door' }));
    expect(await screen.findByRole('img', { name: 'Question visual 1' })).toHaveAttribute('src', 'blob:tree.png');
    expect(screen.getByLabelText('Intro video')).toHaveAttribute('src', 'blob:intro.mp4');
    expect(screen.queryByRole('heading', { name: 'What is this?' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reveal question' }));
    expect(screen.getByRole('heading', { name: 'What is this?' })).toBeVisible();
    expect(screen.queryByRole('img', { name: 'Question visual 1' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Intro video')).not.toBeInTheDocument();
    expect(fetchAuthAPI.mock.calls.some(([path]) => path.endsWith('questions-with-media'))).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Close', exact: true }));
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:tree.png');
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:intro.mp4');

    fireEvent.click(screen.getByRole('button', { name: 'Save question' }));
    await waitFor(() => expect(fetchAuthAPI).toHaveBeenCalledWith(
      '/api/question-sets/my-set/questions-with-media', { method: 'POST', body: expect.any(FormData) },
    ));
    const form = fetchAuthAPI.mock.calls.find(([path]) => path.endsWith('questions-with-media'))[1].body;
    expect(form.get('image_1')).toBe(image);
    expect(form.get('video_url')).toBe(clip);
    expect(JSON.parse(form.get('question'))).toMatchObject({ day_number: 1, question_text: 'What is this?' });
  } finally {
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
    HTMLDialogElement.prototype.showModal = originalShow;
    HTMLDialogElement.prototype.close = originalClose;
  }
});
