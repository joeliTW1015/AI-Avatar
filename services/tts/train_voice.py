"""Fine-tune GPT-SoVITS (v2ProPlus) on a character's extracted dataset.

CLI version of the webui "one-click" dataset prep plus SoVITS (s2) and GPT (s1) training.
Run inside the GPT-SoVITS venv with the GPT-SoVITS checkout as the working directory
(train-voice.sh does both). Reads characters/<id>/voice/dataset/<id>.list, writes
characters/<id>/voice/models/{sovits.pth,gpt.ckpt} and points character.json at them.
"""

import argparse
import glob
import json
import os
import shutil
import subprocess
import sys

import yaml

VERSION = "v2ProPlus"
PRETRAINED_S2G = "GPT_SoVITS/pretrained_models/v2Pro/s2Gv2ProPlus.pth"
PRETRAINED_S2D = "GPT_SoVITS/pretrained_models/v2Pro/s2Dv2ProPlus.pth"
PRETRAINED_S1 = "GPT_SoVITS/pretrained_models/s1v3.ckpt"
BERT = "GPT_SoVITS/pretrained_models/chinese-roberta-wwm-ext-large"
HUBERT = "GPT_SoVITS/pretrained_models/chinese-hubert-base"
SV = "GPT_SoVITS/pretrained_models/sv/pretrained_eres2netv2w24s4ep4.ckpt"
SOVITS_OUT = f"SoVITS_weights_{VERSION}"
GPT_OUT = f"GPT_weights_{VERSION}"


def log(msg: str) -> None:
    print(f"[train] {msg}", flush=True)


def run(script: str, env: dict[str, str], *args: str) -> None:
    root = os.getcwd()
    # Upstream scripts import from both the checkout root and GPT_SoVITS/ (the webui sets this up).
    pythonpath = os.pathsep.join([root, os.path.join(root, "GPT_SoVITS"), os.environ.get("PYTHONPATH", "")])
    full = {
        **os.environ,
        **env,
        "PYTHONPATH": pythonpath,
        "version": VERSION,
        "is_half": "True",
        "_CUDA_VISIBLE_DEVICES": "0",
    }
    subprocess.run([sys.executable, "-s", script, *args], env=full, check=True)


def prepare(inp_text: str, wav_dir: str, exp: str, opt_dir: str) -> None:
    os.makedirs(opt_dir, exist_ok=True)
    base = {"inp_text": inp_text, "inp_wav_dir": wav_dir, "exp_name": exp, "opt_dir": opt_dir, "i_part": "0", "all_parts": "1"}

    text_path = f"{opt_dir}/2-name2text.txt"
    if not os.path.exists(text_path):
        log("1/4 text features (BERT)")
        run("GPT_SoVITS/prepare_datasets/1-get-text.py", {**base, "bert_pretrained_dir": BERT})
        os.replace(f"{opt_dir}/2-name2text-0.txt", text_path)

    if not glob.glob(f"{opt_dir}/5-wav32k/*.wav"):
        log("2/4 HuBERT features + 32k audio")
        run("GPT_SoVITS/prepare_datasets/2-get-hubert-wav32k.py", {**base, "cnhubert_base_dir": HUBERT, "sv_path": SV})
    if not glob.glob(f"{opt_dir}/7-sv_cn/*"):
        log("3/4 speaker-verification embeddings")
        run("GPT_SoVITS/prepare_datasets/2-get-sv.py", {**base, "sv_path": SV})

    sem_path = f"{opt_dir}/6-name2semantic.tsv"
    if not os.path.exists(sem_path) or os.path.getsize(sem_path) < 31:
        log("4/4 semantic tokens")
        run(
            "GPT_SoVITS/prepare_datasets/3-get-semantic.py",
            {**base, "pretrained_s2G": PRETRAINED_S2G, "s2config_path": f"GPT_SoVITS/configs/s2{VERSION}.json"},
        )
        with open(f"{opt_dir}/6-name2semantic-0.tsv", encoding="utf8") as f:
            rows = f.read().strip("\n")
        with open(sem_path, "w", encoding="utf8") as f:
            f.write("item_name\tsemantic_audio\n" + rows + "\n")
        os.remove(f"{opt_dir}/6-name2semantic-0.tsv")


def train_sovits(exp: str, opt_dir: str, epochs: int, batch: int, tmp: str) -> str:
    with open(f"GPT_SoVITS/configs/s2{VERSION}.json") as f:
        cfg = json.load(f)
    os.makedirs(f"{opt_dir}/logs_s2_{VERSION}", exist_ok=True)
    os.makedirs(SOVITS_OUT, exist_ok=True)
    t = cfg["train"]
    t.update(
        batch_size=batch,
        epochs=epochs,
        text_low_lr_rate=0.4,
        pretrained_s2G=PRETRAINED_S2G,
        pretrained_s2D=PRETRAINED_S2D,
        if_save_latest=True,
        if_save_every_weights=True,
        save_every_epoch=epochs,
        gpu_numbers="0",
        grad_ckpt=False,
        lora_rank=32,
    )
    cfg["model"]["version"] = VERSION
    cfg["data"]["exp_dir"] = cfg["s2_ckpt_dir"] = opt_dir
    cfg["save_weight_dir"] = SOVITS_OUT
    cfg["name"] = exp
    cfg["version"] = VERSION
    path = f"{tmp}/s2_{exp}.json"
    with open(path, "w") as f:
        json.dump(cfg, f)
    log(f"training SoVITS: {epochs} epochs, batch {batch}")
    run("GPT_SoVITS/s2_train.py", {}, "--config", path)
    out = sorted(glob.glob(f"{SOVITS_OUT}/{exp}_e{epochs}_*.pth"), key=os.path.getmtime)
    if not out:
        sys.exit("SoVITS weights not found after training")
    return out[-1]


def train_gpt(exp: str, opt_dir: str, epochs: int, batch: int, tmp: str) -> str:
    with open("GPT_SoVITS/configs/s1longer-v2.yaml") as f:
        cfg = yaml.load(f, Loader=yaml.FullLoader)
    os.makedirs(f"{opt_dir}/logs_s1_{VERSION}", exist_ok=True)
    os.makedirs(GPT_OUT, exist_ok=True)
    t = cfg["train"]
    t.update(
        batch_size=batch,
        epochs=epochs,
        save_every_n_epoch=epochs,
        if_save_every_weights=True,
        if_save_latest=True,
        if_dpo=False,
        half_weights_save_dir=GPT_OUT,
        exp_name=exp,
    )
    cfg["pretrained_s1"] = PRETRAINED_S1
    cfg["train_semantic_path"] = f"{opt_dir}/6-name2semantic.tsv"
    cfg["train_phoneme_path"] = f"{opt_dir}/2-name2text.txt"
    cfg["output_dir"] = f"{opt_dir}/logs_s1_{VERSION}"
    path = f"{tmp}/s1_{exp}.yaml"
    with open(path, "w") as f:
        yaml.dump(cfg, f, default_flow_style=False)
    log(f"training GPT: {epochs} epochs, batch {batch}")
    run("GPT_SoVITS/s1_train.py", {"hz": "25hz"}, "--config_file", path)
    out = sorted(glob.glob(f"{GPT_OUT}/{exp}-e{epochs}.ckpt"), key=os.path.getmtime)
    if not out:
        sys.exit("GPT weights not found after training")
    return out[-1]


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--character-dir", required=True)
    ap.add_argument("--name", required=True)
    ap.add_argument("--sovits-epochs", type=int, default=8)
    ap.add_argument("--gpt-epochs", type=int, default=15)
    ap.add_argument("--batch", type=int, default=8)
    args = ap.parse_args()

    char_dir = os.path.abspath(args.character_dir)
    dataset = os.path.join(char_dir, "voice", "dataset")
    inp_text = os.path.join(dataset, f"{args.name}.list")
    if not os.path.exists(inp_text):
        sys.exit(f"dataset list not found: {inp_text} (run extract-voice.sh first)")
    exp = args.name
    opt_dir = os.path.abspath(f"logs/{exp}")
    tmp = os.path.abspath("TEMP")
    os.makedirs(tmp, exist_ok=True)

    prepare(inp_text, os.path.join(dataset, "wavs"), exp, opt_dir)
    sovits = train_sovits(exp, opt_dir, args.sovits_epochs, args.batch, tmp)
    gpt = train_gpt(exp, opt_dir, args.gpt_epochs, args.batch, tmp)

    models = os.path.join(char_dir, "voice", "models")
    os.makedirs(models, exist_ok=True)
    shutil.copy(sovits, os.path.join(models, "sovits.pth"))
    shutil.copy(gpt, os.path.join(models, "gpt.ckpt"))
    cfg_path = os.path.join(char_dir, "character.json")
    with open(cfg_path, encoding="utf-8") as f:
        cfg = json.load(f)
    cfg.setdefault("voice", {}).update(
        {"sovitsWeights": "voice/models/sovits.pth", "gptWeights": "voice/models/gpt.ckpt"}
    )
    with open(cfg_path, "w", encoding="utf-8") as f:
        json.dump(cfg, f, ensure_ascii=False, indent=2)
        f.write("\n")
    log(f"done: {os.path.basename(sovits)} + {os.path.basename(gpt)} -> {models}")


if __name__ == "__main__":
    main()
