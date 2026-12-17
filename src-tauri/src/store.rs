//! Microsoft Store: its own "Rate and review" dialog over the main window, whether it has an update of the app, and the
//! install of that update, which Windows asks about in its own dialogs and closes the app for.
//!
//! Only the Store build has it: an MSIX package signed by the Store. The installers from GitHub
//! and a package registered by hand for testing never ask.
//! Windows refuses the dialog for some installs (no Store account, an elevated app):
//! then the app's review page opens in the Store app instead.

use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;

use crate::error::{Error, Result};

/// Partner Center → Product identity → Store ID
const PRODUCT_ID: &str = "9N5HZ8P1QRMW";

/// The app's page in the Store app, with its "Update" button
fn page_uri() -> String {
    format!("ms-windows-store://pdp/?ProductId={PRODUCT_ID}")
}

/// The app's review page in the Store app
fn review_uri() -> String {
    format!("ms-windows-store://review/?ProductId={PRODUCT_ID}")
}

/// Installed from Microsoft Store: where the install came from, for the rating, the package the statistics name and the
/// updater, which then asks the Store for updates. Not whether the process runs from a package, which autostart and the
/// updater ask too (`autostart::is_packaged`): a package registered by hand has one but is no Store install
pub fn is_store_build() -> bool {
    dialog::is_store_build()
}

/// Asks the Store to show the rating dialog; falls back to the review page in the Store app
pub fn request_rating(app: &AppHandle) {
    dialog::request(app);
}

/// The update the Store has for this install, by the version it names: Microsoft does not say whether that is the new
/// version or the installed one
pub async fn newer_version(app: &AppHandle) -> Result<Option<String>> {
    dialog::newer_version(app).await
}

/// Downloads and installs the update the Store has. Windows asks first in its own dialogs, then closes the app to
/// install it, so a completed install may never get here. Cancelled in those dialogs is no failure
pub async fn install_update(app: &AppHandle) -> Result<()> {
    dialog::install_update(app).await
}

/// The operation runs to its end, or is cancelled when the wait for it is given up, as on a timeout
#[cfg(windows)]
pub(crate) async fn cancelled_if_given_up<T>(operation: impl std::future::IntoFuture<Output = T>, cancel: impl FnOnce()) -> T {
    let given_up = CancelledUnlessDone::new(cancel);
    let ended = operation.await;
    given_up.done();
    ended
}

#[cfg(windows)]
struct CancelledUnlessDone<F: FnOnce()>(Option<F>);

#[cfg(windows)]
impl<F: FnOnce()> CancelledUnlessDone<F> {
    fn new(cancel: F) -> Self {
        Self(Some(cancel))
    }

    fn done(mut self) {
        self.0 = None;
    }
}

#[cfg(windows)]
impl<F: FnOnce()> Drop for CancelledUnlessDone<F> {
    fn drop(&mut self) {
        if let Some(cancel) = self.0.take() {
            cancel();
        }
    }
}

pub fn open_page(app: &AppHandle) -> Result<()> {
    app.opener().open_url(page_uri(), None::<&str>).map_err(|e| Error::other(e.to_string()))
}

#[cfg(windows)]
mod dialog {
    use super::review_uri;
    use crate::error::Error;
    use tauri::{AppHandle, Manager};
    use tauri_plugin_opener::OpenerExt;
    use windows::ApplicationModel::{Package, PackageSignatureKind};
    use windows::Foundation::IAsyncOperation;
    use windows::Foundation::Collections::{IIterable, IVectorView};
    use windows::Services::Store::{StoreContext, StorePackageUpdate, StorePackageUpdateState, StoreRateAndReviewStatus};
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::Shell::IInitializeWithWindow;
    use windows::core::{Interface, Result};

    pub fn is_store_build() -> bool {
        Package::Current()
            .and_then(|package| package.SignatureKind())
            .is_ok_and(|kind| kind == PackageSignatureKind::Store)
    }

    fn open_review_page(app: &AppHandle) {
        if let Err(e) = app.opener().open_url(review_uri(), None::<&str>) {
            log::warn!("store review page did not open: {e}");
        }
    }

    /// A desktop app has to name the window the Store works for
    fn context(owner: HWND) -> Result<StoreContext> {
        let context = StoreContext::GetDefault()?;
        unsafe { context.cast::<IInitializeWithWindow>()?.Initialize(owner)? };
        Ok(context)
    }

    fn main_window(app: &AppHandle) -> Option<HWND> {
        app.get_webview_window(crate::desktop::MAIN).and_then(|window| window.hwnd().ok()).map(|hwnd| HWND(hwnd.0 as _))
    }

    type Updates = IAsyncOperation<IVectorView<StorePackageUpdate>>;

    fn ask_for_updates(app: &AppHandle) -> crate::error::Result<(StoreContext, Updates)> {
        let owner = main_window(app).ok_or_else(|| Error::other("no main window".into()))?;
        let context = context(owner).map_err(store_error)?;
        let updates = context.GetAppAndOptionalStorePackageUpdatesAsync().map_err(store_error)?;
        Ok((context, updates))
    }

    /// Asked from the thread of the window, as Microsoft's documentation of the errors of these methods says
    async fn on_main_thread<T: Send + 'static>(
        app: &AppHandle,
        work: impl FnOnce(&AppHandle) -> crate::error::Result<T> + Send + 'static,
    ) -> crate::error::Result<T> {
        let (sent, done) = tokio::sync::oneshot::channel();
        let main = app.clone();
        app.run_on_main_thread(move || {
            let _ = sent.send(work(&main));
        })
        .map_err(|e| Error::other(e.to_string()))?;
        done.await.map_err(|e| Error::other(e.to_string()))?
    }

    fn store_error(e: windows::core::Error) -> Error {
        Error::other(e.to_string())
    }

    fn named(update: &StorePackageUpdate) -> Result<String> {
        let version = update.Package()?.Id()?.Version()?;
        Ok(format!("{}.{}.{}.{}", version.Major, version.Minor, version.Build, version.Revision))
    }

    pub async fn newer_version(app: &AppHandle) -> crate::error::Result<Option<String>> {
        let (_, asked) = on_main_thread(app, ask_for_updates).await?;
        let updates = asked.await.map_err(store_error)?;
        updates.into_iter().next().map(|update| named(&update)).transpose().map_err(store_error)
    }

    pub async fn install_update(app: &AppHandle) -> crate::error::Result<()> {
        let (context, asked) = on_main_thread(app, ask_for_updates).await?;
        let updates: Vec<_> = asked.await.map_err(store_error)?.into_iter().map(Some).collect();
        if updates.is_empty() {
            return Err(Error::other("Microsoft Store has no update to install".into()));
        }
        let install = move |_: &AppHandle| context.RequestDownloadAndInstallStorePackageUpdatesAsync(&IIterable::from(updates)).map_err(store_error);
        let installing = on_main_thread(app, install).await?;
        let operation = installing.clone();
        let ended = super::cancelled_if_given_up(installing, move || {
            if let Err(e) = operation.Cancel() {
                log::warn!("the Microsoft Store update was not cancelled: {e}");
            }
        })
        .await;
        outcome(ended.and_then(|result| result.OverallState()).map_err(store_error)?)
    }

    /// Installed, or cancelled by the person in Windows' dialogs. A low battery, a connection Windows wants Wi-Fi for
    /// and any other error are left to the app's page in the Store
    pub(super) fn outcome(state: StorePackageUpdateState) -> crate::error::Result<()> {
        log::info!("Microsoft Store update ended with state {}", state.0);
        match state {
            StorePackageUpdateState::Completed | StorePackageUpdateState::Canceled => Ok(()),
            other => Err(Error::other(format!("Microsoft Store update ended with state {}", other.0))),
        }
    }

    fn show(owner: HWND, failed: impl FnOnce() + Send + 'static) -> Result<()> {
        context(owner)?.RequestRateAndReviewAppAsync()?.when(move |result| match result.and_then(|r| r.Status()) {
            Ok(status) if status != StoreRateAndReviewStatus::Error => {
                log::info!("store rating dialog closed with status {}", status.0);
            }
            other => {
                log::warn!("store rating dialog failed: {other:?}");
                failed();
            }
        })
    }

    pub fn request(app: &AppHandle) {
        let handle = app.clone();
        // the Store shows the dialog only when asked from the thread of the window
        let queued = app.run_on_main_thread(move || {
            let fallback = handle.clone();
            let shown = main_window(&handle).map(|owner| show(owner, move || open_review_page(&fallback)));
            if !matches!(shown, Some(Ok(()))) {
                log::warn!("store rating dialog was not shown: {shown:?}");
                open_review_page(&handle);
            }
        });
        if let Err(e) = queued {
            log::warn!("store rating was not requested: {e}");
        }
    }
}

#[cfg(not(windows))]
mod dialog {
    use tauri::AppHandle;

    pub fn is_store_build() -> bool {
        false
    }

    pub fn request(_app: &AppHandle) {}

    pub async fn newer_version(_app: &AppHandle) -> crate::error::Result<Option<String>> {
        Ok(None)
    }

    pub async fn install_update(_app: &AppHandle) -> crate::error::Result<()> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::{is_store_build, page_uri, review_uri};

    #[test]
    fn review_page_is_the_apps_page_in_the_store() {
        assert_eq!(review_uri(), "ms-windows-store://review/?ProductId=9N5HZ8P1QRMW");
    }

    #[test]
    fn the_page_to_update_from_is_the_apps_page_in_the_store() {
        assert_eq!(page_uri(), "ms-windows-store://pdp/?ProductId=9N5HZ8P1QRMW");
    }

    #[cfg(windows)]
    #[test]
    fn an_update_installed_or_cancelled_is_no_failure_and_any_error_of_the_store_is() {
        use super::dialog::outcome;
        use windows::Services::Store::StorePackageUpdateState as State;
        assert!(outcome(State::Completed).is_ok());
        assert!(outcome(State::Canceled).is_ok());
        for failed in [State::OtherError, State::ErrorLowBattery, State::ErrorWiFiRecommended, State::ErrorWiFiRequired] {
            assert!(outcome(failed).is_err(), "{}", failed.0);
        }
    }

    #[cfg(windows)]
    #[test]
    fn an_operation_given_up_on_while_it_runs_is_cancelled_once_and_a_finished_one_is_not() {
        use super::cancelled_if_given_up;
        use std::future::Future;
        use std::pin::pin;
        use std::task::{Context, Poll, Waker};
        let cancelled = std::cell::Cell::new(0);
        let cancel = || cancelled.set(cancelled.get() + 1);
        let mut context = Context::from_waker(Waker::noop());

        let mut running = Box::pin(cancelled_if_given_up(std::future::pending::<()>(), cancel));
        assert!(running.as_mut().poll(&mut context).is_pending());
        assert_eq!(cancelled.get(), 0);
        drop(running);
        assert_eq!(cancelled.get(), 1);

        let finished = pin!(cancelled_if_given_up(std::future::ready(7), cancel));
        assert_eq!(finished.poll(&mut context), Poll::Ready(7));
        assert_eq!(cancelled.get(), 1);
    }

    /// Read from the source: a real install needs the Store and a newer version of the app in it
    #[cfg(windows)]
    #[test]
    fn the_store_install_is_waited_for_only_through_its_cancel() {
        let source = include_str!("store.rs").replace("\r\n", "\n");
        let install = &source[source.find("    pub async fn install_update(app: &AppHandle)").unwrap()..];
        let install = &install[..install.find("\n    }\n").unwrap()];
        assert!(install.contains("let ended = super::cancelled_if_given_up(installing, move || {"));
        assert!(install.contains("operation.Cancel()"));
        assert_eq!(install.matches(".await").count(), 4, "{install}");
    }

    #[test]
    fn a_build_outside_a_store_package_is_not_a_store_build() {
        assert!(!is_store_build());
    }
}
