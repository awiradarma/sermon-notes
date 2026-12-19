import { useEditor, EditorContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { Bold, Italic, List, ListOrdered, Heading1, Heading2, Quote, Type } from 'lucide-react';
import { useEffect, useState } from 'react';

const FONT_SIZES = ['prose-sm', 'prose-base', 'prose-lg', 'prose-xl'];

export function TipTapEditor({
  content,
  onChange,
  onFocusChange,
}: {
  content: string;
  onChange: (html: string) => void;
  onFocusChange?: (focused: boolean) => void;
}) {
  const [fontSizeIndex, setFontSizeIndex] = useState(1); // default 'prose-base'
  const [isEditorFocused, setIsEditorFocused] = useState(false);
  const [isMobile, setIsMobile] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth < 768 : false,
  );
  const [keyboardOffset, setKeyboardOffset] = useState(0);

  const editor = useEditor({
    extensions: [StarterKit],
    content,
    onUpdate: ({ editor }) => {
      onChange(editor.getHTML());
    },
    onFocus: () => {
      setIsEditorFocused(true);
      onFocusChange?.(true);
    },
    onBlur: () => {
      setIsEditorFocused(false);
      onFocusChange?.(false);
    },
    editorProps: {
      attributes: {
        class: 'focus:outline-none min-h-[50vh] pb-32 h-full',
      },
    },
  });

  useEffect(() => {
    if (editor && content !== editor.getHTML() && !editor.isFocused) {
      editor.commands.setContent(content);
    }
  }, [content, editor]);

  // Track viewport width & mobile virtual keyboard offset so toolbar docks cleanly above keyboard while focused
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const updateViewport = () => {
      setIsMobile(window.innerWidth < 768);
      if (window.visualViewport) {
        const vv = window.visualViewport;
        const offset = Math.max(0, Math.round(window.innerHeight - (vv.height + vv.offsetTop)));
        setKeyboardOffset(offset);
      } else {
        setKeyboardOffset(0);
      }
    };

    updateViewport();
    window.addEventListener('resize', updateViewport);
    window.visualViewport?.addEventListener('resize', updateViewport);
    window.visualViewport?.addEventListener('scroll', updateViewport);
    return () => {
      window.removeEventListener('resize', updateViewport);
      window.visualViewport?.removeEventListener('resize', updateViewport);
      window.visualViewport?.removeEventListener('scroll', updateViewport);
    };
  }, []);

  if (!editor) {
    return null;
  }

  const cycleFontSize = () => {
    setFontSizeIndex((prev) => (prev + 1) % FONT_SIZES.length);
  };

  const dockAboveKeyboard = isMobile && isEditorFocused;

  // Prevent toolbar button mousedown from blurring the editor on touch/mouse devices
  const keepFocus = (e: React.MouseEvent) => {
    e.preventDefault();
  };

  return (
    <div className="w-full relative block">
      <div
        data-testid="formatting-toolbar"
        data-sticky-mode={dockAboveKeyboard ? 'keyboard' : 'inline'}
        style={dockAboveKeyboard ? { bottom: `${keyboardOffset}px` } : undefined}
        className={
          dockAboveKeyboard
            ? 'fixed left-0 right-0 z-50 flex items-center gap-1 px-2 py-1.5 pb-[max(0.375rem,env(safe-area-inset-bottom))] bg-background/95 dark:bg-card/95 backdrop-blur-sm border-t border-border shadow-[0_-2px_12px_rgba(0,0,0,0.08)] overflow-x-auto no-scrollbar'
            : 'relative md:sticky md:top-12 md:z-20 flex flex-wrap items-center gap-1 p-1.5 sm:p-2 bg-background/95 supports-[backdrop-filter]:bg-background/80 backdrop-blur border border-border rounded-t-xl shadow-sm w-full transition-all duration-200'
        }
      >
        <button
          type="button"
          title="Bold"
          onMouseDown={keepFocus}
          onClick={() => editor.chain().focus().toggleBold().run()}
          className={`p-2 rounded-md transition-colors shrink-0 ${
            editor.isActive('bold')
              ? 'bg-primary/20 text-primary'
              : 'hover:bg-muted text-muted-foreground'
          }`}
        >
          <Bold className="w-4 h-4" />
        </button>
        <button
          type="button"
          title="Italic"
          onMouseDown={keepFocus}
          onClick={() => editor.chain().focus().toggleItalic().run()}
          className={`p-2 rounded-md transition-colors shrink-0 ${
            editor.isActive('italic')
              ? 'bg-primary/20 text-primary'
              : 'hover:bg-muted text-muted-foreground'
          }`}
        >
          <Italic className="w-4 h-4" />
        </button>
        <div className="w-px h-5 bg-border mx-0.5 shrink-0" />
        <button
          type="button"
          title="Heading 1"
          onMouseDown={keepFocus}
          onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}
          className={`p-2 rounded-md transition-colors shrink-0 ${
            editor.isActive('heading', { level: 1 })
              ? 'bg-primary/20 text-primary'
              : 'hover:bg-muted text-muted-foreground'
          }`}
        >
          <Heading1 className="w-4 h-4" />
        </button>
        <button
          type="button"
          title="Heading 2"
          onMouseDown={keepFocus}
          onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
          className={`p-2 rounded-md transition-colors shrink-0 ${
            editor.isActive('heading', { level: 2 })
              ? 'bg-primary/20 text-primary'
              : 'hover:bg-muted text-muted-foreground'
          }`}
        >
          <Heading2 className="w-4 h-4" />
        </button>
        <div className="w-px h-5 bg-border mx-0.5 shrink-0" />
        <button
          type="button"
          title="Bullet List"
          onMouseDown={keepFocus}
          onClick={() => editor.chain().focus().toggleBulletList().run()}
          className={`p-2 rounded-md transition-colors shrink-0 ${
            editor.isActive('bulletList')
              ? 'bg-primary/20 text-primary'
              : 'hover:bg-muted text-muted-foreground'
          }`}
        >
          <List className="w-4 h-4" />
        </button>
        <button
          type="button"
          title="Numbered List"
          onMouseDown={keepFocus}
          onClick={() => editor.chain().focus().toggleOrderedList().run()}
          className={`p-2 rounded-md transition-colors shrink-0 ${
            editor.isActive('orderedList')
              ? 'bg-primary/20 text-primary'
              : 'hover:bg-muted text-muted-foreground'
          }`}
        >
          <ListOrdered className="w-4 h-4" />
        </button>
        <button
          type="button"
          title="Quote"
          onMouseDown={keepFocus}
          onClick={() => editor.chain().focus().toggleBlockquote().run()}
          className={`p-2 rounded-md transition-colors shrink-0 ${
            editor.isActive('blockquote')
              ? 'bg-primary/20 text-primary'
              : 'hover:bg-muted text-muted-foreground'
          }`}
        >
          <Quote className="w-4 h-4" />
        </button>

        <div className="flex-1" />

        <button
          type="button"
          title="Change Font Size"
          onMouseDown={keepFocus}
          onClick={cycleFontSize}
          className="p-2 flex items-center justify-center rounded-md transition-colors hover:bg-muted text-primary shrink-0"
        >
          <Type className="w-4 h-4 font-bold" />
        </button>
      </div>

      <div
        className={`px-3.5 py-4 md:px-8 md:py-6 bg-card shadow-sm border-x border-b border-border ${
          dockAboveKeyboard ? 'border-t rounded-xl' : 'rounded-b-xl'
        } min-h-[55vh] prose dark:prose-invert ${FONT_SIZES[fontSizeIndex]} max-w-full transition-all duration-200`}
      >
        <EditorContent editor={editor} />
      </div>
    </div>
  );
}
