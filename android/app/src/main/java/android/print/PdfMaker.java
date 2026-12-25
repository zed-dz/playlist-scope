package android.print;

import android.os.CancellationSignal;
import android.os.ParcelFileDescriptor;
import java.io.File;

/**
 * Writes a page straight to a PDF file, with no print screen. It sits in this package because the
 * constructors of the two callbacks below are only open to it.
 */
public final class PdfMaker {
    public interface Done { void end(int pages, String error); }

    public static void write(final PrintDocumentAdapter adapter, PrintAttributes paper, final File out, final Done done) {
        adapter.onLayout(null, paper, new CancellationSignal(), new PrintDocumentAdapter.LayoutResultCallback() {
            @Override public void onLayoutFinished(PrintDocumentInfo info, boolean changed) {
                try {
                    final ParcelFileDescriptor fd = ParcelFileDescriptor.open(out, ParcelFileDescriptor.MODE_CREATE | ParcelFileDescriptor.MODE_TRUNCATE | ParcelFileDescriptor.MODE_READ_WRITE);
                    adapter.onWrite(new PageRange[]{PageRange.ALL_PAGES}, fd, new CancellationSignal(), new PrintDocumentAdapter.WriteResultCallback() {
                        private void end(int pages, String error) {
                            try { fd.close(); } catch (Exception ignored) { }
                            adapter.onFinish();
                            done.end(pages, error);
                        }
                        @Override public void onWriteFinished(PageRange[] pages) { end(pages.length, pages.length == 0 ? "The PDF came out empty." : null); }
                        @Override public void onWriteFailed(CharSequence error) { end(0, error == null ? "The PDF could not be written." : error.toString()); }
                        @Override public void onWriteCancelled() { end(0, "Stopped."); }
                    });
                } catch (Exception e) { done.end(0, String.valueOf(e.getMessage())); }
            }
            @Override public void onLayoutFailed(CharSequence error) { done.end(0, error == null ? "The page could not be laid out." : error.toString()); }
            @Override public void onLayoutCancelled() { done.end(0, "Stopped."); }
        }, null);
    }
}
