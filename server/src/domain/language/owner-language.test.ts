import { describe, expect, it } from 'vitest';
import { detectLanguage, isOwnerLanguageChoice, languageName, OWNER_LANGUAGES } from './owner-language.js';

const repeat = (text: string, times: number): string[] => Array.from({ length: times }, () => text);

describe('detectLanguage', () => {
  it('recognizes each language it offers from ordinary sentences', () => {
    const samples: Record<string, string> = {
      en: 'What is the best way to do this, and how can you help with that? I would not have it for my project.',
      pt: 'Você pode me ajudar com isso? Eu não quero fazer mais uma vez, mas tbm não sei como está a situação agora.',
      es: 'Usted puede ayudar con eso? No quiero hacer más, pero también hay muy poco tiempo y ya es tarde ahora.',
      fr: 'Je veux faire cela avec vous, mais ce que nous avons dans cette maison est déjà plus que je peux faire.',
      de: 'Ich kann das nicht machen, aber wir sind schon hier und ich weiß auch nicht, was die anderen jetzt machen.',
      it: 'Voglio fare questo con te, ma non sono sicuro che sia già una cosa che puoi fare anche adesso qui.',
    };
    expect(Object.keys(samples)).toEqual(OWNER_LANGUAGES);
    for (const [code, text] of Object.entries(samples)) expect([code, detectLanguage(repeat(text, 4))]).toEqual([code, code]);
  });

  it('reads informal Portuguese without accents', () => {
    expect(detectLanguage(repeat('vc pode ver isso pra mim? nao quero que ele faça de novo, entao tbm tem que mudar aqui', 4))).toBe('pt');
  });

  it('says nothing about too little text', () => {
    expect(detectLanguage([])).toBeUndefined();
    expect(detectLanguage(['ok', 'sim', 'pode ser'])).toBeUndefined();
  });

  it('says nothing about an evenly mixed corpus', () => {
    const en = 'What is the best way to do this, and how can you help with that for my project?';
    const pt = 'Você pode me ajudar com isso? Eu não quero fazer mais uma vez, mas não sei como está.';
    expect(detectLanguage([...repeat(en, 5), ...repeat(pt, 4)])).toBeUndefined();
  });

  it('is not moved by code, commands or links the owner pasted', () => {
    const pt = repeat('você pode ver por que isso não está funcionando? quero que rode de novo agora', 4);
    const pasted = '```\n' + 'if this is not the value that you have, do it with the other for\n'.repeat(40) + '```\n`the and is are you` https://example.com/the/and/is/are/you';
    expect(detectLanguage([...pt, pasted])).toBe('pt');
  });
});

describe('the stored choice', () => {
  it('is empty for "infer it" or a short lowercase code', () => {
    expect(['', 'pt', 'en', 'fil'].map(isOwnerLanguageChoice)).toEqual([true, true, true, true]);
    expect(['PT', 'pt-BR', 'portuguese', 'p', ' pt'].map(isOwnerLanguageChoice)).toEqual([false, false, false, false, false]);
  });

  it('names a language for a prompt, and an unknown one by its code', () => {
    expect(languageName('pt')).toBe('Portuguese');
    expect(languageName('fil')).toContain('"fil"');
  });
});
