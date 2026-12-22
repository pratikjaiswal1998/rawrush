import PhotosUI
import UIKit
import UniformTypeIdentifiers

/// The Open button: a photo from Photos (the original: ProRAW stays RAW,
/// HDR HEIC keeps its gain map) or from Files.
final class PhotoPicker: NSObject, PHPickerViewControllerDelegate, UIDocumentPickerDelegate {
    private let onPick: (URL) -> Void
    private let onError: (String) -> Void
    private weak var controller: UIViewController?
    init(onPick: @escaping (URL) -> Void, onError: @escaping (String) -> Void) {
        self.onPick = onPick
        self.onError = onError
    }

    /// Asks Photos or Files, from `controller`; `anchor` (points in its view)
    /// places the choice on iPad.
    func present(from controller: UIViewController, anchor: CGRect) {
        self.controller = controller
        let choice = UIAlertController(title: nil, message: nil, preferredStyle: .actionSheet)
        choice.addAction(UIAlertAction(title: "Photos", style: .default) { [weak self, weak controller] _ in
            guard let self, let controller else { return }
            controller.present(self.photosPicker(), animated: true)
        })
        choice.addAction(UIAlertAction(title: "Files", style: .default) { [weak self, weak controller] _ in
            guard let self, let controller else { return }
            controller.present(self.filesPicker(), animated: true)
        })
        choice.addAction(UIAlertAction(title: "Cancel", style: .cancel))
        choice.popoverPresentationController?.sourceView = controller.view
        choice.popoverPresentationController?.sourceRect = anchor
        controller.present(choice, animated: true)
    }

    private func photosPicker() -> PHPickerViewController {
        var config = PHPickerConfiguration()
        config.filter = .images
        config.selectionLimit = 1
        // The file as it is in the library: no JPEG conversion.
        config.preferredAssetRepresentationMode = .current
        let picker = PHPickerViewController(configuration: config)
        picker.delegate = self
        return picker
    }

    private func filesPicker() -> UIDocumentPickerViewController {
        let types = PhotoFormats.extensions.compactMap { UTType(filenameExtension: $0) } + [.image]
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: types, asCopy: true)
        picker.delegate = self
        return picker
    }

    // MARK: PHPickerViewControllerDelegate
    func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
        picker.dismiss(animated: true)
        guard let provider = results.first?.itemProvider else { return }
        let types = provider.registeredTypeIdentifiers.compactMap { UTType($0) }
        // The RAW when there is one (ProRAW, or RAW+JPEG), else the photo as stored.
        guard let type = types.first(where: { $0.conforms(to: .rawImage) }) ?? types.first(where: { $0.conforms(to: .image) })
        else { onError("This item isn’t a photo RawRush can open."); return }
        let ext = type.preferredFilenameExtension ?? "jpg"
        let name = "\(provider.suggestedName ?? "Photo").\(ext)"
        let note = PhotoLoadingNote()
        note.progress = provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, error in
            // `url` is deleted when this returns: copy it first.
            let copy = url.flatMap { PhotoImports.copy($0, named: name) }
            DispatchQueue.main.async {
                note.removeFromSuperview()
                if note.progress?.isCancelled == true { return }
                if let copy { self.onPick(copy); return }
                NSLog("RawRush: Photos couldn’t hand over \(name): \(error?.localizedDescription ?? "no copy")")
                self.onError("The photo couldn’t be loaded. If it’s only in iCloud, check your internet connection and try again.")
            }
        }
        if let view = controller?.view { note.show(in: view) }
    }

    // MARK: UIDocumentPickerDelegate
    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        guard let url = urls.first else { return }
        if let copy = PhotoImports.copy(url) { onPick(copy) } else { onError("The file couldn’t be opened.") }
    }
}

/// Covers the editor while Photos hands over a photo, which can take a while
/// when it's only in iCloud: how far it is, and a way out.
private final class PhotoLoadingNote: UIView {
    var progress: Progress? { didSet { bar.observedProgress = progress } }
    private let bar = UIProgressView(progressViewStyle: .default)

    func show(in view: UIView) {
        frame = view.bounds
        autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(self) // from now on Open can't be tapped again

        let label = UILabel()
        label.text = "Getting the photo from Photos…"
        label.font = .preferredFont(forTextStyle: .subheadline)
        let cancel = UIButton(configuration: .plain(), primaryAction: UIAction(title: "Cancel") { [weak self] _ in
            self?.progress?.cancel()
            self?.removeFromSuperview()
        })
        let stack = UIStackView(arrangedSubviews: [label, bar, cancel])
        stack.axis = .vertical
        stack.alignment = .center
        stack.spacing = 14
        stack.translatesAutoresizingMaskIntoConstraints = false
        addSubview(stack)
        NSLayoutConstraint.activate([
            stack.centerXAnchor.constraint(equalTo: centerXAnchor),
            stack.centerYAnchor.constraint(equalTo: centerYAnchor),
            bar.widthAnchor.constraint(equalToConstant: 220),
        ])
        // A photo that's on the iPhone is there at once: no flash for it.
        stack.alpha = 0
        UIView.animate(withDuration: 0.2, delay: 0.5, options: .allowUserInteraction) {
            stack.alpha = 1
            self.backgroundColor = EditorViewController.background.withAlphaComponent(0.9)
        }
    }
}
