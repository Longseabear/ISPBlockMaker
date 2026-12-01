# v0.1.45 · 시나리오 기반 ISP 워크플로우

ISP 실험 조건과 입력/기준 이미지 묶음을 저장하고 같은 하네스를 조건별로 재사용할 수 있습니다.

- **시나리오 관리**: 이름·목적·태그·ISP 설정, 복제/삭제, 버전 충돌 방지.
- **하네스 연결**: 시나리오별 Run 인자, 실행 전 점검, 사용한 설정/이미지 명세를 실행 기록과 에이전트 컨텍스트에 고정.
- **Image Viewer**: 이미지 순서·역할·설명·표시 설정 저장, 묶음의 이전/다음 이동, 에이전트용 경로 명세.
- **MCP와 문서**: 시나리오 CRUD·전달·점검 도구, 프로젝트 스킬과 사용 가이드 업데이트. 공개 읽기 전용 MCP에는 시나리오가 노출되지 않습니다.

상단 **시나리오**에서 시작하세요. ISP 설정은 실행 컨텍스트이며 실제 코드/설정 파일을 자동으로 고치지 않습니다. 프로그램 인자는 명시적으로 Run 단계에 연결합니다. 자세한 사용법과 점검 결과는 [시나리오 가이드](https://github.com/Longseabear/ISPBlockMaker/blob/main/docs/scenarios.md)를 참고하세요.

## 다운로드 / 업데이트

Windows는 `ISPBlockMaker-Setup.exe`를 사용하세요. RHEL 8 x86_64에 Node 22.16이 이미 있고 용량이 제한된 환경은 `ISPBlockMaker-0.1.45-linux-x64-rhel8-offline-slim.tar.gz`를 사용하세요. npm 설치·네트워크·컴파일러 없이 기존 Node 22.x와 Git으로 실행합니다. Node까지 포함한 오프라인 패키지도 제공합니다.

```sh
tar -xzf ISPBlockMaker-0.1.45-linux-x64-rhel8-offline-slim.tar.gz
cd ISPBlockMaker-0.1.45-linux-x64-rhel8-offline-slim
bash setup.sh
./isp-block-maker --version
./isp-block-maker ~/ISPWorkspaces/my-project
```

기존 서버를 종료하고 새 패키지에서 같은 workspace를 지정하세요. PATH를 등록했다면 새 패키지 폴더로 갱신하세요. 여러 프로젝트의 포트 자동 지정과 기존 프로젝트 주소 재사용은 유지됩니다. `.sha256` 파일로 다운로드 무결성을 확인할 수 있습니다.
