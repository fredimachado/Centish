// SPDX-License-Identifier: AGPL-3.0-only
// Private Windows ASIO player for the adjacent Soundor Centish.vst3.
#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_audio_devices/juce_audio_devices.h>
#include <atomic>
#include <cmath>

using namespace juce;

static File sibling (const String& name)
{
    return File::getSpecialLocation (File::currentExecutableFile).getSiblingFile (name);
}

class Player final : private AudioIODeviceCallback
{
public:
    ~Player() override { disconnect(); }

    String load()
    {
        OwnedArray<PluginDescription> list;
        format.findAllTypesForFile (list, sibling ("Centish.vst3").getFullPathName());
        if (list.isEmpty())
            return "Keep the Centish.vst3 folder next to Centish Live.exe.";

        String error;
        amp = format.createInstanceFromDescription (*list[0], 44100.0, 128, error);
        if (! amp)
            return "Could not open the Centish plug-in. " + error;

        auto buses = amp->getBusesLayout();
        buses.getChannelSet (true, 0) = AudioChannelSet::mono();
        buses.getChannelSet (false, 0) = AudioChannelSet::stereo();
        if (! amp->setBusesLayout (buses))
            return "Centish requires a mono input and two outputs.";
        return {};
    }

    String connect (int requestedSize)
    {
        disconnect();
        if (! asio)
            return "ASIO is unavailable.";
        asio->scanForDevices();
        String driver;
        for (auto name : asio->getDeviceNames())
            if (name.containsIgnoreCase ("AXE") && name.containsIgnoreCase ("IO"))
                driver = name;
        if (driver.isEmpty())
            return "AXE IO ASIO not found. Connect the interface and install the IK driver.";

        device.reset (asio->createDevice (driver, driver));
        if (! device || device->getInputChannelNames().size() < 2
                     || device->getOutputChannelNames().size() < 2)
            return "AXE I/O unavailable. Check the USB cable and close other audio hosts.";

        const auto rate = device->getCurrentSampleRate();
        const auto size = requestedSize > 0 ? requestedSize : device->getDefaultBufferSize();
        // Both bit masks enable channels 1 and 2. The amp gets just the selected input.
        auto error = device->open (BigInteger (3), BigInteger (3), rate, size);
        if (error.isNotEmpty())
            return error;
        device->start (this);
        if (! device->isPlaying())
            return "ASIO did not start. Close any other app using the AXE I/O and retry.";
        return {};
    }

    void disconnect()
    {
        if (device)
        {
            device->stop();
            device->close();
            device.reset();
        }
    }

    String status() const
    {
        if (! device || ! device->isPlaying())
            return "Audio stopped";
        const auto sr = device->getCurrentSampleRate();
        const auto latency = device->getInputLatencyInSamples() + device->getOutputLatencyInSamples();
        auto info = device->getName() + "   /   " + String (sr / 1000, 1) + " kHz   /   Out 1-2";
        if (sr > 0 && latency > 0)
            info += "   /   " + String (1000.0 * latency / sr, 1) + " ms reported I/O";
        return info;
    }

    // Exercise the actual VST3 in memory. No ASIO device, recording or playback.
    String check()
    {
        String result;
        for (auto rate : { 44100, 48000 })
        {
            for (auto n : { 64, 128, 256 })
            {
                prepare (rate, n);
                AudioBuffer<float> source (2, n), dest (2, n);
                source.clear();
                // Leave input 1 silent to catch accidental channel selection.
                source.setSample (1, 0, 0.25f);
                int first = -1;
                float peak = 0;
                for (int b = 0; b < 24; ++b)
                {
                    process (source.getArrayOfReadPointers(), dest.getArrayOfWritePointers(), n);
                    for (int i = 0; i < n; ++i)
                    {
                        const auto x = dest.getSample (0, i);
                        if (! std::isfinite (x) || x != dest.getSample (1, i))
                            return "FAIL: non-finite signal or unmatched mono outputs";
                        peak = jmax (peak, std::abs (x));
                        if (first < 0 && std::abs (x) > 1.0e-6f)
                            first = b * n + i;
                    }
                    source.clear();
                }
                amp->releaseResources();
                if (first < 0 || first >= n || peak < 0.0001f)
                    return "FAIL: no processed signal in the first block";
                result += String (rate) + " Hz, " + String (n) + " samples, first output at sample "
                          + String (first) + ", peak " + String (peak, 5) + "\n";
            }
        }
        return result;
    }

    std::atomic<int> input { 1 }; // zero-based
    std::atomic<bool> muted { false };
    VST3PluginFormat format;
    std::unique_ptr<AudioPluginInstance> amp;
    std::unique_ptr<AudioIODeviceType> asio { AudioIODeviceType::createAudioIODeviceType_ASIO() };
    std::unique_ptr<AudioIODevice> device;

private:
    MidiBuffer midi;
    float level = 0;

    void prepare (double rate, int n)
    {
        level = 0;
        amp->setRateAndBufferSizeDetails (rate, n);
        amp->prepareToPlay (rate, n);
    }

    void audioDeviceAboutToStart (AudioIODevice* d) override
    {
        prepare (d->getCurrentSampleRate(), d->getCurrentBufferSizeSamples());
    }

    void audioDeviceStopped() override { amp->releaseResources(); }

    void process (const float* const* in, float* const* out, int n)
    {
        ScopedNoDenormals noDenormals;
        AudioBuffer<float> block (out, 2, n);
        block.copyFrom (0, 0, in[input.load()], n);
        block.clear (1, 0, n);
        midi.clear();
        amp->processBlock (block, midi);

        // Match the original standalone's monitoring level. No dry mix or queue.
        const float target = muted.load() ? 0.0f : 0.55f;
        block.applyGainRamp (0, n, level, target);
        level = target;
    }

    void audioDeviceIOCallbackWithContext (const float* const* in, int ni,
                                           float* const* out, int no, int n,
                                           const AudioIODeviceCallbackContext&) override
    {
        if (ni == 2 && no == 2 && in[0] && in[1] && out[0] && out[1])
            process (in, out, n);
        else
            for (int i = 0; i < no; ++i)
                if (out[i])
                    FloatVectorOperations::clear (out[i], n);
    }
};

class Panel final : public Component, private Timer
{
public:
    explicit Panel (Player& p) : player (p), editor (p.amp->createEditorAndMakeActive())
    {
        if (editor)
            addAndMakeVisible (*editor);
        setOpaque (true);
        for (auto* c : { static_cast<Component*> (&info), static_cast<Component*> (&input),
                         static_cast<Component*> (&buffer), static_cast<Component*> (&action) })
            addAndMakeVisible (*c);
        info.setColour (Label::textColourId, Colour (0xffebefe5));
        info.setFont (FontOptions (14.0f));
        input.addItem ("Input 1", 1);
        input.addItem ("Input 2", 2);
        input.setSelectedId (2, dontSendNotification);
        input.onChange = [this] { player.input = input.getSelectedId() - 1; };
        buffer.onChange = [this] { open (buffer.getSelectedId()); };
        action.onClick = [this]
        {
            if (failed)
                open (0);
            else
            {
                player.muted = ! player.muted;
                action.setButtonText (player.muted ? "Unmute" : "Mute");
            }
        };
        action.setColour (TextButton::buttonColourId, Colour (0xff47544c));
        setSize (editor ? jmax (824, editor->getWidth()) : 824, editor ? editor->getHeight() + 52 : 52);
    }

    ~Panel() override
    {
        stopTimer();
        player.disconnect();
    }

    void open (int requestedSize)
    {
        stopTimer();
        auto error = player.connect (requestedSize);
        failed = error.isNotEmpty();
        buffer.clear (dontSendNotification);
        if (failed)
        {
            player.disconnect();
            info.setText (error, dontSendNotification);
            action.setButtonText ("Retry");
        }
        else
        {
            auto actual = player.device->getCurrentBufferSizeSamples();
            auto sizes = player.device->getAvailableBufferSizes();
            sizes.addIfNotAlreadyThere (actual);
            sizes.sort();
            for (int n : sizes)
                if (n == actual || (n >= 32 && n <= 1024))
                    buffer.addItem (String (n) + " samples", n);
            buffer.setSelectedId (actual, dontSendNotification);
            action.setButtonText (player.muted ? "Unmute" : "Mute");
            info.setText (player.status(), dontSendNotification);
            startTimerHz (2);
        }
        buffer.setEnabled (! failed);
    }

    void paint (Graphics& g) override { g.fillAll (Colour (0xff202822)); }

    void resized() override
    {
        auto area = getLocalBounds();
        auto row = area.removeFromBottom (52).reduced (16, 10);
        action.setBounds (row.removeFromRight (84));
        row.removeFromRight (10);
        buffer.setBounds (row.removeFromRight (134));
        row.removeFromRight (10);
        input.setBounds (row.removeFromRight (108));
        info.setBounds (row.reduced (4, 0));
        if (editor)
            editor->setBounds (area);
    }

private:
    void timerCallback() override
    {
        info.setText (player.status(), dontSendNotification);
        if (! player.device->isPlaying())
        {
            failed = true;
            action.setButtonText ("Retry");
            buffer.setEnabled (false);
            stopTimer();
        }
    }

    Player& player;
    std::unique_ptr<AudioProcessorEditor> editor;
    Label info;
    ComboBox input, buffer;
    TextButton action;
    bool failed = false;
};

class Window final : public DocumentWindow
{
public:
    explicit Window (Panel* panel)
        : DocumentWindow ("Centish Live", Colour (0xff202822), minimiseButton | closeButton)
    {
        setUsingNativeTitleBar (true);
        setContentOwned (panel, true);
        centreWithSize (getWidth(), getHeight());
        setVisible (true);
    }

    void closeButtonPressed() override { JUCEApplication::getInstance()->systemRequestedQuit(); }
};

class LiveApp final : public JUCEApplication
{
public:
    const String getApplicationName() override { return "Centish Live"; }
    const String getApplicationVersion() override { return "0.1.0"; }
    bool moreThanOneInstanceAllowed() override { return false; }

    void initialise (const String& args) override
    {
        player = std::make_unique<Player>();
        const auto error = player->load();
        if (args.trim() == "--check")
        {
            const auto result = error.isEmpty() ? player->check() : "FAIL: " + error;
            const auto written = sibling ("Centish Live check.log").replaceWithText (result);
            setApplicationReturnValue (! written || result.startsWith ("FAIL") ? 1 : 0);
            quit();
            return;
        }
        if (error.isNotEmpty())
        {
            NativeMessageBox::showMessageBoxAsync (MessageBoxIconType::WarningIcon, "Centish Live",
                error, nullptr, ModalCallbackFunction::create ([] (int) { JUCEApplication::quit(); }));
            return;
        }
        auto* panel = new Panel (*player);
        window = std::make_unique<Window> (panel);
        panel->open (0);
    }

    void anotherInstanceStarted (const String&) override
    {
        if (window)
            window->toFront (true);
    }

    void shutdown() override
    {
        window.reset();
        player.reset();
    }

private:
    std::unique_ptr<Player> player;
    std::unique_ptr<Window> window;
};

START_JUCE_APPLICATION (LiveApp)
