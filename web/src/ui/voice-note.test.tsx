// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatMessage } from './chat-message';
import { VoiceNote } from './voice-note';

vi.mock('../lib/syntax-highlighter', () => ({ highlightCode: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const SRC = 'data:audio/webm;base64,YQ==';

describe('VoiceNote', () => {
  it('keeps the transcript folded until the arrow is pressed', () => {
    render(<VoiceNote src={SRC} transcript="spoken words" />);
    expect(screen.queryByTestId('voice-note-transcript')).toBeNull();

    fireEvent.click(screen.getByTestId('voice-note-transcript-toggle'));
    expect(screen.getByTestId('voice-note-transcript').textContent).toBe('spoken words');
    expect(screen.getByTestId('voice-note-transcript-toggle').getAttribute('aria-expanded')).toBe('true');

    fireEvent.click(screen.getByTestId('voice-note-transcript-toggle'));
    expect(screen.queryByTestId('voice-note-transcript')).toBeNull();
  });

  it('plays and pauses the recording', () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
    const { container } = render(<VoiceNote src={SRC} transcript="spoken words" />);
    const audio = container.querySelector('audio');
    expect(audio?.getAttribute('src')).toBe(SRC);

    fireEvent.click(screen.getByTestId('voice-note-play'));
    expect(play).toHaveBeenCalledOnce();
    fireEvent.play(audio!);
    expect(screen.getByTestId('voice-note-play').getAttribute('aria-label')).toBe('Pause voice note');

    fireEvent.click(screen.getByTestId('voice-note-play'));
    expect(pause).toHaveBeenCalledOnce();
    fireEvent.pause(audio!);
    expect(screen.getByTestId('voice-note-play').getAttribute('aria-label')).toBe('Play voice note');
  });

  it('disables the player while the recording is not loaded but still shows the words', () => {
    render(<VoiceNote src="" transcript="spoken words" />);
    expect(screen.getByTestId('voice-note-play')).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByTestId('voice-note-transcript-toggle'));
    expect(screen.getByTestId('voice-note-transcript').textContent).toBe('spoken words');
  });
});

describe('ChatMessage with a voice note', () => {
  it('shows the player instead of the text bubble and keeps other attachments', () => {
    render(
      <ChatMessage
        message={{
          role: 'user',
          content: 'spoken words',
          thinking: '',
          tools: [],
          attachments: [
            { name: 'Voice note.webm', type: 'audio/webm', dataUri: SRC, voice: true },
            { name: 'notes.txt', type: 'text/plain', dataUri: 'data:text/plain;base64,YQ==' },
          ],
        }}
      />,
    );
    expect(screen.getByTestId('voice-note')).toBeTruthy();
    expect(screen.queryByText('spoken words')).toBeNull();
    expect(screen.getByText('notes.txt')).toBeTruthy();
    expect(screen.queryByText('Voice note.webm')).toBeNull();
  });
});
